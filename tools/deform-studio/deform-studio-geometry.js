/* デフォルメ工房の形の処理(DOM を使わない)。Worker と Node の試験から使う。
   切れ目の補完と、色の面の境い目を直線・円弧・ベジェ曲線で近似して描き直す形状近似。
   利用者の「輪郭工房」(geometry.js)の計算を元に、輪郭線を図形のまま描くための線の一覧を返すよう足した */
(function (root) {
  'use strict';

  /* ---- 切れ目の補完 ---- */

  /* 細い線の短い切れ目を埋める。両端は元のラベルで確かめ、埋めた所が同じ回の別の補完のきっかけにならないようにする */
  function bridgedOf(labels, w, h, mask, limit) {
    const output = labels.slice(),
      changed = [];
    if (!limit) return { output, changed };
    for (const [dx, dy] of [
      [1, 0],
      [0, 1],
      [1, 1],
      [-1, 1],
    ]) {
      const step = dy * w + dx,
        side = dx * w - dy;
      const inside = (x, y) => x >= 0 && x < w && y >= 0 && y < h;
      for (let y = 1; y < h - 1; y++)
        for (let x = 1; x < w - 1; x++) {
          const p = y * w + x,
            ink = labels[p],
            ground = labels[p + step];
          if (ink < 0 || ground < 0 || ground === ink || labels[p - step] !== ink) continue;
          if (!inside(x - 2 * dx, y - 2 * dy) || labels[p - 2 * step] !== ink) continue;
          let length = 1;
          while (
            length <= limit &&
            inside(x + (length + 1) * dx, y + (length + 1) * dy) &&
            labels[p + (length + 1) * step] === ground
          )
            length++;
          if (
            length * Math.hypot(dx, dy) > limit ||
            !inside(x + (length + 3) * dx, y + (length + 3) * dy)
          )
            continue;
          const q = p + (length + 1) * step;
          if (labels[q] !== ink || labels[q + step] !== ink || labels[q + 2 * step] !== ink)
            continue;
          let valid = true;
          for (let k = 0; k <= length + 1; k++) {
            const i = p + k * step,
              px = x + k * dx,
              py = y + k * dy;
            if (
              px < 1 ||
              px >= w - 1 ||
              py < 1 ||
              py >= h - 1 ||
              mask[i] ||
              labels[i - side] !== ground ||
              labels[i + side] !== ground ||
              (k > 0 && k <= length && output[i] !== ground)
            ) {
              valid = false;
              break;
            }
          }
          if (valid)
            for (let k = 1; k <= length; k++) {
              output[p + k * step] = ink;
              changed.push(p + k * step);
            }
        }
    }
    return { output, changed };
  }

  /* ---- 形状近似 ---- */

  const distanceOf = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  const mixOf = (a, b, t) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
  const lastOf = (list, back) => list[list.length - (back || 1)];
  function unitOf(a, b) {
    const length = distanceOf(a, b) || 1;
    return { x: (b.x - a.x) / length, y: (b.y - a.y) / length };
  }
  function turnOf(a, b, c) {
    const u = unitOf(a, b),
      v = unitOf(b, c);
    return Math.atan2(u.x * v.y - u.y * v.x, u.x * v.x + u.y * v.y);
  }

  /* points[start..end] を 1 つの形で近似する(type 0 直線・1 円弧・2 ベジェ)。誤差が limit を超えたら null */
  function fittedPieceOf(points, start, end, type, limit) {
    const a = points[start],
      b = points[end],
      n = end - start,
      chord = distanceOf(a, b);
    if (chord < 0.01) return null;
    const axis = unitOf(a, b);
    let evaluate;
    if (type === 0) {
      evaluate = (t) => mixOf(a, b, t);
    } else if (type === 1) {
      /* 両端を通る円を、最小二乗で決める */
      const mid = mixOf(a, b, 0.5);
      let top = 0,
        bottom = 0;
      for (let i = start + 1; i < end; i++) {
        const x = points[i].x - mid.x,
          y = points[i].y - mid.y;
        const normal = 2 * (axis.x * y - axis.y * x);
        top += normal * (x * x + y * y - (chord * chord) / 4);
        bottom += normal * normal;
      }
      if (bottom < 0.001) return null;
      const center = { x: mid.x - (axis.y * top) / bottom, y: mid.y + (axis.x * top) / bottom };
      const radius = distanceOf(center, a),
        angle = Math.atan2(a.y - center.y, a.x - center.x);
      if (radius > chord * 20) return null;
      const sweep = turnOf(a, center, b);
      const delta = sweep > 0 ? sweep - Math.PI : sweep + Math.PI;
      evaluate = (t) => ({
        x: center.x + radius * Math.cos(angle + t * delta),
        y: center.y + radius * Math.sin(angle + t * delta),
      });
    } else {
      /* 取っ手の長さを解く。向きは点の並びの端の向きにそろえる */
      const span = Math.min(4, Math.floor(n / 2));
      const u = unitOf(a, points[start + span]),
        v = unitOf(b, points[end - span]);
      let aa = 0,
        ab = 0,
        bb = 0,
        ar = 0,
        br = 0;
      for (let k = 1; k < n; k++) {
        const t = k / n,
          q = 1 - t,
          L = 3 * t * q * q,
          R = 3 * q * t * t;
        const base = mixOf(a, b, t * t * (3 - 2 * t));
        const x = points[start + k].x - base.x,
          y = points[start + k].y - base.y;
        aa += L * L;
        ab += L * R * (u.x * v.x + u.y * v.y);
        bb += R * R;
        ar += L * (x * u.x + y * u.y);
        br += R * (x * v.x + y * v.y);
      }
      const det = aa * bb - ab * ab;
      if (det < 1e-6) return null;
      const left = (ar * bb - br * ab) / det,
        right = (br * aa - ar * ab) / det;
      if (Math.min(left, right) < 0 || Math.max(left, right) > n) return null;
      evaluate = (t) => {
        const q = 1 - t,
          L = 3 * q * q * t * left,
          R = 3 * q * t * t * right,
          base = mixOf(a, b, t * t * (3 - 2 * t));
        return { x: base.x + L * u.x + R * v.x, y: base.y + L * u.y + R * v.y };
      };
    }
    let error = 0;
    for (let k = 1; k < n; k++) {
      const p = points[start + k];
      const t =
        type === 0
          ? Math.min(1, Math.max(0, ((p.x - a.x) * axis.x + (p.y - a.y) * axis.y) / chord))
          : k / n;
      const d = distanceOf(p, evaluate(t));
      if (d > limit) return null;
      error += d * d;
    }
    const count = type === 0 ? 1 : Math.max(3, Math.ceil(n / 2));
    const path = [a];
    for (let i = 1; i < count; i++) path.push(evaluate(i / count));
    path.push(b);
    return { type, path, error: error / n };
  }

  /* 折れ線を、長さ 1 ほどの等間隔の点に置き直す */
  function resampledOf(chain) {
    const lengths = [0];
    for (let i = 1; i < chain.length; i++)
      lengths.push(lengths[i - 1] + distanceOf(chain[i - 1], chain[i]));
    const total = lastOf(lengths),
      count = Math.max(1, Math.round(total));
    const points = [chain[0]];
    let j = 1;
    for (let i = 1; i < count; i++) {
      const target = (total * i) / count;
      while (j < chain.length - 1 && lengths[j] < target) j++;
      points.push(
        mixOf(chain[j - 1], chain[j], (target - lengths[j - 1]) / (lengths[j] - lengths[j - 1])),
      );
    }
    points.push(lastOf(chain));
    return points;
  }

  /* 折れ線の角を切り落とす(Chaikin の方法。1 回で各辺の 1/4 と 3/4 の点に置き換える)。閉じていない時は両端を残す */
  function roundedOf(path, closed) {
    if (path.length < 3) return path;
    const out = closed ? [] : [path[0]],
      count = closed ? path.length - 1 : path.length - 1;
    for (let i = 0; i < count; i++) {
      const a = path[i],
        b = path[i + 1];
      if (closed || i > 0) out.push(mixOf(a, b, 0.25));
      if (closed || i < count - 1) out.push(mixOf(a, b, 0.75));
    }
    if (closed) out.push(out[0]);
    else out.push(lastOf(path));
    return out;
  }

  /* 境い目の点の並びを、角で区切ってから、直線・円弧・ベジェの並びに分ける(動的計画法)。
     loop は、分かれ道に触れずに 1 周した線(始めの点も角を切ってよい) */
  function approximatedOf(raw, settings, corners, loop) {
    const last = raw.length - 1;
    if (last < 4) return [{ type: 0, path: raw }];
    const curve = settings.curve || 0,
      radius = settings.smoothing + Math.round(curve / 25),
      cornerAngle = settings.corner + curve * 0.6;
    const points = raw.map((p, i) => {
      const r = Math.min(radius, i, last - i);
      if (!r) return p;
      let x = 0,
        y = 0;
      for (let j = i - r; j <= i + r; j++) {
        x += raw[j].x;
        y += raw[j].y;
      }
      return { x: x / (2 * r + 1), y: y / (2 * r + 1) };
    });
    const cuts = [0],
      span = Math.max(2, Math.round(settings.minLength / 2));
    let peak = -1,
      best = 0;
    for (let i = span; i <= last - span; i++) {
      const angle = Math.abs(turnOf(points[i - span], points[i], points[i + span]));
      const local = Math.abs(turnOf(raw[i - 2], raw[i], raw[i + 2]));
      if (angle > (cornerAngle * Math.PI) / 180 && local > 0.68) {
        if (angle > best) {
          best = angle;
          peak = i;
        }
      } else if (peak >= 0) {
        cuts.push(peak);
        points[peak] = raw[peak];
        corners.push(raw[peak]);
        peak = -1;
        best = 0;
      }
    }
    if (peak >= 0) {
      cuts.push(peak);
      points[peak] = raw[peak];
      corners.push(raw[peak]);
    }
    cuts.push(last);
    const segments = [];
    const limits = [settings.lineError, settings.arcError, settings.curveError].map(
      (e) => e * (0.35 + settings.strength * 0.013),
    );
    const costs = [1.6 - settings.lineBias * 0.012, 1.9 - settings.arcBias * 0.012, 1.85];
    for (let ci = 1; ci < cuts.length; ci++) {
      const samples = resampledOf(points.slice(cuts[ci - 1], cuts[ci] + 1));
      const end = samples.length - 1;
      const stride = Math.max(2, Math.floor(settings.minLength / 2));
      const nodes = [0];
      for (let i = stride; i < end - 1; i += stride) nodes.push(i);
      nodes.push(end);
      /* 戻る範囲を 32 までに限り、長い線でも待たせない */
      const dp = [{ cost: 0 }];
      for (let j = 1; j < nodes.length; j++) {
        let winner = { cost: Infinity };
        for (let i = j - 1; i >= Math.max(0, j - 32); i--) {
          for (let type = 0; type < 3; type++) {
            if (type && nodes[j] - nodes[i] < 4) continue;
            if (dp[i].cost + costs[type] >= winner.cost) continue;
            const piece = fittedPieceOf(samples, nodes[i], nodes[j], type, limits[type]);
            if (!piece) continue;
            const previous = dp[i].piece && dp[i].piece.path;
            const angle = previous
              ? turnOf(lastOf(previous, 2), lastOf(previous), piece.path[1])
              : 0;
            const cost =
              dp[i].cost + costs[type] + piece.error * 0.18 + (angle * angle * settings.join) / 100;
            if (cost < winner.cost) winner = { cost, piece, from: i };
          }
        }
        if (!winner.piece)
          winner = {
            cost: dp[j - 1].cost + 3,
            from: j - 1,
            piece: { type: 0, path: samples.slice(nodes[j - 1], nodes[j] + 1) },
          };
        dp.push(winner);
      }
      const pieces = [];
      for (let i = nodes.length - 1; i > 0; i = dp[i].from) pieces.push(dp[i].piece);
      pieces.reverse();
      /* 線のなめらかさ: 角と角の間の形を 1 本の折れ線にまとめ、角を切り落とす(Chaikin)。両端(角・分かれ道)は動かさない */
      const rounds = curve > 0 ? Math.min(3, 1 + Math.floor(curve / 34)) : 0;
      if (rounds) {
        let path = [];
        for (const piece of pieces)
          for (let i = path.length ? 1 : 0; i < piece.path.length; i++) path.push(piece.path[i]);
        const closed = loop && cuts.length === 2;
        for (let r = 0; r < rounds; r++) path = roundedOf(path, closed);
        segments.push({ type: 2, path });
      } else segments.push(...pieces);
    }
    return segments;
  }

  /* 境い目を辿って近似し、面の色を描き直す。格子の辺は隣り合う 2 つの面のどちらにも属するので 1 回だけ辿り、
     分かれ道・画像の端・保護した所で止める。返す物: 描き直した画素(1 画素を 2×2 で見て混ぜる)、
     形の種類で色分けした境い目の絵(diagnostic)、線の一覧 strokes({ path, left, right }。座標は画素の角)、数 */
  function reconstructedOf(labels, w, h, mask, rgb, alpha, settings, changed) {
    const stride = w + 1,
      links = new Uint8Array(stride * (h + 1)),
      stops = new Uint8Array(links.length);
    const offsets = [1, stride, -1, -stride];
    const rows = Array.from({ length: h * 2 }, () => []);
    const diagnostic = new Uint8ClampedArray(w * h * 4);
    const counts = [0, 0, 0],
      corners = [],
      strokes = [];
    const colors = [
      [201, 49, 54, 255],
      [30, 104, 213, 255],
      [0, 132, 80, 255],
    ];
    for (let p = 0; p < labels.length; p++) {
      const x = p % w,
        y = Math.floor(p / w),
        v = y * stride + x;
      if (x > 0 && labels[p - 1] !== labels[p]) {
        links[v] |= 2;
        links[v + stride] |= 8;
      }
      if (y > 0 && labels[p - w] !== labels[p]) {
        links[v] |= 1;
        links[v + 1] |= 4;
      }
      if (mask[p] || labels[p] < 0)
        stops[v] = stops[v + 1] = stops[v + stride] = stops[v + stride + 1] = 1;
      diagnostic.set([246, 245, 240, alpha[p] ? 255 : 0], p * 4);
    }
    for (let v = 0; v < links.length; v++) {
      if (!links[v]) continue;
      const x = v % stride,
        y = Math.floor(v / stride);
      if (![3, 5, 6, 9, 10, 12].includes(links[v]) || !x || x === w || !y || y === h) stops[v] = 1;
    }
    function dot(x, y, color, r = 0) {
      x = Math.floor(x);
      y = Math.floor(y);
      for (let j = y - r; j <= y + r; j++)
        for (let i = x - r; i <= x + r; i++)
          if (i >= 0 && i < w && j >= 0 && j < h) diagnostic.set(color, 4 * (j * w + i));
    }
    function draw(a, b, left, right, type) {
      const steps = Math.ceil(distanceOf(a, b) * 1.5);
      for (let i = 0; i < steps; i++) {
        const p = mixOf(a, b, i / steps);
        dot(p.x, p.y, colors[type]);
      }
      const min = Math.max(0, Math.ceil(2 * Math.min(a.y, b.y) - 0.5));
      const max = Math.min(2 * h, Math.ceil(2 * Math.max(a.y, b.y) - 0.5));
      for (let j = min; j < max; j++) {
        const t = ((j + 0.5) / 2 - a.y) / (b.y - a.y);
        rows[j].push({ x: a.x + (b.x - a.x) * t, label: b.y > a.y ? left : right });
      }
    }
    function trace(start) {
      const x = start % stride,
        y = Math.floor(start / stride);
      const raw = [{ x, y }];
      let v = start,
        left,
        right;
      do {
        const dir = 31 - Math.clz32(links[v]);
        if (v === start) {
          const p = y * w + x;
          const pair = [
            [p - w, p],
            [p, p - 1],
            [p - 1, p - w - 1],
            [p - w - 1, p - w],
          ][dir];
          left = labels[pair[0]];
          right = labels[pair[1]];
        }
        links[v] &= ~(1 << dir);
        v += offsets[dir];
        links[v] &= ~(1 << ((dir + 2) % 4));
        raw.push({ x: v % stride, y: Math.floor(v / stride) });
      } while (v !== start && !stops[v] && links[v]);
      const pieces = approximatedOf(raw, settings, corners, v === start && !stops[start]);
      const path = [];
      for (const { type, path: piece } of pieces) {
        counts[type] += type === 0 ? piece.length - 1 : 1;
        for (let i = 1; i < piece.length; i++) draw(piece[i - 1], piece[i], left, right, type);
        for (let i = path.length ? 1 : 0; i < piece.length; i++) path.push(piece[i]);
      }
      strokes.push({ path, left, right });
    }
    for (const pass of [1, 0])
      for (let v = 0; v < links.length; v++) if (stops[v] === pass) while (links[v]) trace(v);
    for (const p of corners) dot(p.x, p.y, [249, 143, 12, 255], 1);
    for (const p of changed) dot(p % w, Math.floor(p / w), [181, 28, 193, 255], 1);
    /* 線をなめらかにすると、近い 2 本の線の左右が入れ替わり、行の途中から違う色が続くことがある。
       その画素の周り(3×3)に無い色は使わず、元の色にする */
    function isNear(label, x, y) {
      for (let j = Math.max(0, y - 1); j <= Math.min(h - 1, y + 1); j++)
        for (let i = Math.max(0, x - 1); i <= Math.min(w - 1, x + 1); i++)
          if (labels[j * w + i] === label) return true;
      return false;
    }
    const pixels = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) {
      const sums = new Float32Array(w * 3);
      for (let j = 2 * y; j < 2 * y + 2; j++) {
        const row = rows[j].sort((a, b) => a.x - b.x);
        let current = labels[y * w],
          i = 0;
        for (let k = 0; k < w * 2; k++) {
          while (i < row.length && row[i].x <= (k + 0.5) / 2) current = row[i++].label;
          const x = k >> 1,
            p = y * w + x;
          if (!alpha[p]) continue;
          const color = rgb[current < 0 || mask[p] || !isNear(current, x, y) ? labels[p] : current];
          for (let c = 0; c < 3; c++) sums[3 * x + c] += color[c] / 4;
        }
      }
      for (let x = 0; x < w; x++) {
        const p = y * w + x;
        for (let c = 0; c < 3; c++) pixels[p * 4 + c] = sums[3 * x + c];
        pixels[p * 4 + 3] = alpha[p];
      }
    }
    return { pixels, diagnostic, strokes, counts, cornerCount: corners.length };
  }

  /* ---- 輪郭線を図形のまま描く ---- */

  /* 線の一覧を太さ width で塗る。画素の中心から線分までの距離で、縁を 1 画素なめらかにする(端は丸い)。
     返す物: 画素ごとの塗りの割合 cover と、その線の番号 owner(一番濃く塗った線) */
  function strokedOf(strokes, w, h, width) {
    const cover = new Float32Array(w * h),
      owner = new Int32Array(w * h).fill(-1),
      half = width / 2;
    strokes.forEach((stroke, index) => {
      const path = stroke.path;
      for (let s = 1; s < path.length; s++) {
        const a = path[s - 1],
          b = path[s],
          dx = b.x - a.x,
          dy = b.y - a.y,
          length2 = dx * dx + dy * dy;
        const x0 = Math.max(0, Math.floor(Math.min(a.x, b.x) - half - 1)),
          x1 = Math.min(w - 1, Math.ceil(Math.max(a.x, b.x) + half + 1)),
          y0 = Math.max(0, Math.floor(Math.min(a.y, b.y) - half - 1)),
          y1 = Math.min(h - 1, Math.ceil(Math.max(a.y, b.y) + half + 1));
        for (let y = y0; y <= y1; y++)
          for (let x = x0; x <= x1; x++) {
            const cx = x + 0.5,
              cy = y + 0.5,
              t = length2
                ? Math.max(0, Math.min(1, ((cx - a.x) * dx + (cy - a.y) * dy) / length2))
                : 0,
              d = Math.hypot(cx - (a.x + t * dx), cy - (a.y + t * dy)),
              c = Math.max(0, Math.min(1, half - d + 0.5)),
              p = y * w + x;
            if (c > cover[p]) {
              cover[p] = c;
              owner[p] = index;
            }
          }
      }
    });
    return { cover, owner };
  }

  const api = { bridgedOf, fittedPieceOf, roundedOf, approximatedOf, reconstructedOf, strokedOf };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.DeformGeometry = api;
})(typeof self !== 'undefined' ? self : this);
