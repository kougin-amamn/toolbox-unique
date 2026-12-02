/* 印象派アトリエの局所パレットの試験(docs/design/impressionist.md の T-03) */
const a = require('assert');
const C = require('../../tools/impressionist/impressionist-color');
const Q = require('../../tools/impressionist/impressionist-palette');
const P = require('../../tools/impressionist/impressionist-planner');

const random = P.randomOf(3);
const targets = [
  [0.6, 0.3, 0.1],
  [0.1, 0.4, 0.7],
  [0.2, 0.6, 0.15],
  [0.5, 0.5, 0.5],
  [0.9, 0.85, 0.3],
  [0.05, 0.05, 0.08],
];

/* T-03(R-02): 面積比は 0 以上で和が 1、混ぜた色は目標に近い。色は目標と違う(分割している) */
targets.forEach((t) => {
  [0.2, 0.5].forEach((spread) => {
    const p = Q.paletteOf(t, { spread, count: 3, accent: 0, random });
    const sum = p.weights.reduce((s, w) => s + w, 0);
    a.ok(Math.abs(sum - 1) < 1e-6, 'T-03 和が 1');
    a.ok(
      p.weights.every((w) => w >= 0),
      'T-03 0 以上',
    );
    a.equal(p.colors.length, 3);
    p.colors.forEach((c) =>
      a.ok(
        c.every((v) => v >= 0 && v <= 1),
        'T-03 色は色域の中',
      ),
    );
    const mix = Q.mixOf(p.colors, p.weights);
    const lab = (c) => C.oklabOf(...c);
    const d = Math.hypot(...lab(mix).map((v, i) => v - lab(t)[i]));
    a.ok(d < 0.03, 'T-03 混ぜた色が目標に近い(' + t + ' / ' + spread + ' / ' + d.toFixed(4) + ')');
  });
});
const vivid = Q.paletteOf([0.6, 0.3, 0.1], { spread: 0.5, count: 3, accent: 0, random });
const hues = vivid.colors.map((c) => C.oklchOf(C.oklabOf(...c))[2]);
a.ok(Math.max(...hues) - Math.min(...hues) > 0.3, 'T-03 色相をずらした色が並ぶ');

/* 灰色は色相が不安定なので、色相をずらさず明るさだけをずらす */
const gray = Q.paletteOf([0.5, 0.5, 0.5], { spread: 0.5, count: 3, accent: 0, random });
gray.colors.forEach((c) => a.ok(C.oklchOf(C.oklabOf(...c))[1] < 0.02, '灰色の分割は無彩色のまま'));

/* 本数の割り振り */
a.deepEqual(Q.countsOf([0.7, 0.2, 0.1], 3), [2, 1, 0]);
a.deepEqual(Q.countsOf([0.34, 0.33, 0.33], 3), [1, 1, 1]);
a.equal(
  Q.countsOf([0.1, 0.6, 0.3], 7).reduce((s, v) => s + v, 0),
  7,
  '合計は指定の本数',
);
