/* 印象派アトリエの筆の配置の試験(docs/design/impressionist.md の T-04〜T-06) */
const a = require('assert');
const C = require('../../tools/impressionist/impressionist-color');
const A = require('../../tools/impressionist/impressionist-analysis');
const P = require('../../tools/impressionist/impressionist-planner');
const presets = require('../../tools/impressionist/impressionist-presets.json');

/* 小さな合成画像(左は空のグラデーション、右は斜めの縞)から、筆を置くための入力を作る */
const W = 200,
  H = 150;
function inputOf(seed) {
  const n = W * H,
    r = new Float32Array(n),
    g = new Float32Array(n),
    b = new Float32Array(n),
    L = new Float32Array(n);
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      if (x < W / 2) {
        r[i] = 0.3 + 0.6 * (y / H);
        g[i] = 0.5 + 0.3 * (y / H);
        b[i] = 0.9 - 0.5 * (y / H);
      } else {
        const on = Math.sin((x + y) / 4) > 0;
        r[i] = on ? 0.8 : 0.95;
        g[i] = on ? 0.3 : 0.93;
        b[i] = on ? 0.2 : 0.88;
      }
      L[i] = C.oklabOf(C.linearOf(r[i]), C.linearOf(g[i]), C.linearOf(b[i]))[0];
    }
  const grad = A.gradientOf(L, W, H);
  const field = A.structureOf(grad.gx, grad.gy, W, H, 1.5);
  const mag = new Float32Array(n).map((v, i) => Math.hypot(grad.gx[i], grad.gy[i]));
  return {
    width: W,
    height: H,
    seed,
    color: { r, g, b },
    lightness: L,
    angle: field.angle,
    confidence: field.confidence,
    importance: A.importanceOf(mag, L, mag, W, H, 2),
  };
}
const settings = { directionStrength: 0.8 };
function paint(seed) {
  const state = P.createState(inputOf(seed));
  const layers = presets.layers.map((layer, i) =>
    P.planLayer(state, layer, settings, seed * 100 + i),
  );
  return { state, layers };
}

/* T-04(R-05): 同じ入力とシードなら同じ筆、シードを変えると変わる */
const first = paint(7),
  second = paint(7),
  other = paint(8);
first.layers.forEach((layer, i) => {
  a.equal(layer.length, second.layers[i].length, 'T-04 層 ' + i + ' の本数が同じ');
  a.ok(
    layer.every((v, k) => v === second.layers[i][k]),
    'T-04 層 ' + i + ' の筆が同じ',
  );
});
a.ok(
  other.layers[0].some((v, k) => v !== first.layers[0][k]),
  'T-04 シードを変えると変わる',
);

/* T-05(R-02): 下塗りの後、計算用の絵は全部覆われている。どの層も上限の本数を超えない */
const cover = P.createState(inputOf(3));
P.planLayer(cover, presets.layers[0], settings, 1);
a.ok(
  cover.coverage.every((c) => c >= 0.99),
  'T-05 下塗りで全面を覆う(最小 ' + Math.min(...cover.coverage).toFixed(3) + ')',
);
first.layers.forEach((layer, i) => {
  const count = layer.length / P.FIELDS;
  /* 下塗りだけは、覆いきれない所への足しを上限の外にする */
  if (i > 0) a.ok(count <= presets.layers[i].cap, 'T-05 層 ' + i + ' は上限以内(' + count + ')');
  a.ok(count > 0, '層 ' + i + ' に筆がある');
});

/* 下塗り → 基本形状 → 色彩と重ねるほど、色彩の層の細かさで見た誤差が減る */
const state = P.createState(inputOf(5));
const errors = [];
presets.layers.slice(0, 3).forEach((layer, i) => {
  P.planLayer(state, layer, settings, i + 1);
  errors.push(P.cellErrorsOf(state, P.referenceOf(state, presets.layers[2]), 4).mean);
});
for (let i = 1; i < errors.length; i++)
  a.ok(
    errors[i] < errors[i - 1],
    '層を重ねると誤差が減る(' + errors.map((e) => e.toFixed(4)).join(' → ') + ')',
  );
/* 細部の層は、細部の細かさで見た誤差を減らす */
const fine = () => P.cellErrorsOf(state, P.referenceOf(state, presets.layers[3]), 2).mean;
const before = fine();
P.planLayer(state, presets.layers[3], settings, 9);
a.ok(
  fine() < before,
  '細部の層は細かい誤差を減らす(' + before.toFixed(4) + ' → ' + fine().toFixed(4) + ')',
);

/* 筆の向きは方向場に従う(縞の所の筆は縞に沿う) */
const form = first.layers[1];
let along = 0,
  total = 0;
for (let k = 0; k < form.length; k += P.FIELDS) {
  if (form[k] * Math.max(W, H) < W / 2 + 10) continue;
  total++;
  let d = Math.abs(form[k + 4] - -Math.PI / 4) % Math.PI;
  d = Math.min(d, Math.PI - d);
  if (d < (20 * Math.PI) / 180) along++;
}
a.ok(total > 10 && along / total > 0.6, '縞の所の筆は縞に沿う(' + along + ' / ' + total + ')');

/* 乱数は 0〜1 で、同じシードなら同じ並び */
const r1 = P.randomOf(42),
  r2 = P.randomOf(42);
for (let i = 0; i < 100; i++) {
  const v = r1();
  a.ok(v >= 0 && v < 1);
  a.equal(v, r2());
}

/* T-06(R-02): 筆触分割を ON にすると、近くの色のばらつきが増え、セルの平均の色のずれは大きく増えない
   (わざと並べた色が誤差として塗りつぶされない) */
function colorLayers(division) {
  const state = P.createState(inputOf(11));
  const s = { directionStrength: 0.8, division, hueSpread: 0.35, accent: 0 };
  presets.layers.slice(0, 3).forEach((layer, i) => P.planLayer(state, layer, s, 50 + i));
  return state;
}
function spreadOf(state) {
  /* 4×4 画素ごとの OKLab の a・b の標準偏差の平均(色のばらつき) */
  let total = 0,
    count = 0;
  for (let y = 0; y + 4 <= H; y += 4)
    for (let x = 0; x + 4 <= W / 2; x += 4) {
      const labs = [];
      for (let j = 0; j < 4; j++)
        for (let i = 0; i < 4; i++) {
          const k = ((y + j) * W + x + i) * 3;
          labs.push(
            C.oklabOf(
              C.linearOf(state.canvas[k]),
              C.linearOf(state.canvas[k + 1]),
              C.linearOf(state.canvas[k + 2]),
            ),
          );
        }
      [1, 2].forEach((c) => {
        const m = labs.reduce((s, l) => s + l[c], 0) / labs.length;
        total += Math.sqrt(labs.reduce((s, l) => s + (l[c] - m) ** 2, 0) / labs.length);
        count++;
      });
    }
  return total / count;
}
const off = colorLayers(0),
  on = colorLayers(1);
const reference = P.referenceOf(off, presets.layers[2]);
const errorOff = P.cellErrorsOf(off, reference, 6).mean,
  errorOn = P.cellErrorsOf(on, reference, 6).mean;
a.ok(
  spreadOf(on) > spreadOf(off) * 1.3,
  'T-06 分割で色のばらつきが増える(' +
    spreadOf(off).toFixed(4) +
    ' → ' +
    spreadOf(on).toFixed(4) +
    ')',
);
a.ok(
  errorOn < errorOff * 1.5 + 0.005,
  'T-06 平均の色のずれは大きく増えない(' + errorOff.toFixed(4) + ' → ' + errorOn.toFixed(4) + ')',
);
