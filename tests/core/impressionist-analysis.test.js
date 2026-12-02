/* 印象派アトリエの解析の試験(docs/design/impressionist.md の T-02) */
const a = require('assert');
const A = require('../../tools/impressionist/impressionist-analysis');

const W = 160,
  H = 120;
function plane(fn) {
  const p = new Float32Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) p[y * W + x] = fn(x, y);
  return p;
}
/* 向きの差(180 度で一周する) */
function angleError(a1, a2) {
  let d = Math.abs(a1 - a2) % Math.PI;
  return (Math.min(d, Math.PI - d) * 180) / Math.PI;
}
function medianError(field, tangentOf) {
  const errors = [];
  for (let y = 8; y < H - 8; y += 2)
    for (let x = 8; x < W - 8; x += 2) {
      const i = y * W + x;
      if (field.confidence[i] > 0.5) errors.push(angleError(field.angle[i], tangentOf(x, y)));
    }
  errors.sort((p, q) => p - q);
  return { median: errors[Math.floor(errors.length / 2)], count: errors.length };
}
function fieldOf(p) {
  const g = A.gradientOf(p, W, H);
  return A.structureOf(g.gx, g.gy, W, H, 2);
}

/* T-02(R-02): 斜めの縞では、筆の向きは縞に沿う(縞の法線と直交) */
[0, 0.4, 1.1, 2.3].forEach((phi) => {
  const p = plane(
    (x, y) => 0.5 + 0.5 * Math.sin((2 * Math.PI * (x * Math.cos(phi) + y * Math.sin(phi))) / 12),
  );
  const r = medianError(fieldOf(p), () => phi + Math.PI / 2);
  a.ok(
    r.count > 100 && r.median < 15,
    'T-02 縞 ' + phi + ' の向きの誤差 ' + r.median.toFixed(1) + '°',
  );
});

/* T-02: 同心円では、筆の向きは円の接線 */
const cx = W / 2,
  cy = H / 2;
const rings = plane((x, y) => 0.5 + 0.5 * Math.sin(Math.hypot(x - cx, y - cy) / 2.5));
const r2 = medianError(fieldOf(rings), (x, y) => Math.atan2(y - cy, x - cx) + Math.PI / 2);
a.ok(r2.count > 100 && r2.median < 15, 'T-02 同心円の向きの誤差 ' + r2.median.toFixed(1) + '°');

/* 平らな所は確信度が低い */
const flat = fieldOf(plane(() => 0.5));
a.ok(
  flat.confidence.every((c) => c < 0.01),
  '平らな所の確信度は 0',
);

/* ぼかしは平均を保ち、ばらつきを減らす */
const noise = plane((x, y) => ((x * 7919 + y * 104729) % 97) / 97);
const blurred = A.blur(noise, W, H, 3);
const mean = (p) => p.reduce((s, v) => s + v, 0) / p.length;
const spread = (p) => Math.sqrt(mean(p.map((v) => (v - mean(p)) ** 2)));
a.ok(Math.abs(mean(blurred) - mean(noise)) < 0.01, 'ぼかしは平均を保つ');
a.ok(spread(blurred) < spread(noise) / 3, 'ぼかしはばらつきを減らす');

/* ガイドフィルターは段差(縁)を保ち、細かい揺れを減らす */
const step = plane((x, y) => (x < W / 2 ? 0.2 : 0.8) + ((x * 31 + y * 17) % 7) / 100);
const guided = A.guidedFilter(step, step, W, H, 4, 0.001);
a.ok(guided[60 * W + 20] < 0.3 && guided[60 * W + 140] > 0.7, 'ガイドフィルターは段差を保つ');
a.ok(Math.abs(guided[60 * W + W / 2 - 3] - guided[60 * W + W / 2 + 2]) > 0.4, '縁は鋭いまま');

/* 重要度は縁で高く、平らな所で低い。0〜1 */
const g = A.gradientOf(step, W, H);
const mag = new Float32Array(W * H).map((v, i) => Math.hypot(g.gx[i], g.gy[i]));
const imp = A.importanceOf(mag, step, mag, W, H, 3);
a.ok(imp[60 * W + W / 2] > imp[60 * W + 20] + 0.3, '重要度は縁で高い');
a.ok(
  imp.every((v) => v >= 0 && v <= 1),
  '重要度は 0〜1',
);

/* 半分の大きさ */
const half = A.halfOf(step, W, H);
a.equal(half.width, W / 2);
a.ok(
  Math.abs(half.plane[10 * half.width + 5] - step[20 * W + 10]) < 0.05,
  '半分にしても値はほぼ同じ',
);
