/* チラつきチェッカーの計算の試験(docs/design/flicker-checker.md の T-01〜T-05) */
const a = require('assert');
const C = require('../../tools/flicker-checker/flicker-checker-core');

/* 決まった乱数で、縞(cycles 本・明暗差 depth)と雑音の入った明るさの並びを作る */
let seed = 1;
function random() {
  seed = (seed * 16807) % 2147483647;
  return seed / 2147483647;
}
function stripes(cycles, depth, options = {}) {
  const n = options.length || 480;
  const signal = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = (2 * Math.PI * cycles * i) / n;
    signal[i] =
      (options.mean || 150) *
        (1 + depth * Math.sin(t) + (options.harmonic || 0) * Math.sin(2 * t)) +
      (i * 0.05 * (options.mean || 150)) / 150 +
      (random() - 0.5) * 4;
  }
  return signal;
}
function measure(make, frames = 20) {
  let power = null,
    result;
  for (let f = 0; f < frames; f++) {
    result = C.analyzeSignal(make(), power);
    power = result.power;
  }
  return result;
}

/* T-01(R-01): 縞がある時は、本数と明暗差をおおよそ正しく求め、チラつきありと判定する */
let r = measure(() => stripes(2.5, 0.1));
a.ok(Math.abs(r.cycles - 2.5) < 0.1, 'T-01 縞 2.5 本(' + r.cycles + ')');
a.ok(r.depth > 0.07 && r.depth < 0.12, 'T-01 明暗差 10%(' + r.depth + ')');
a.equal(C.levelOf(r), 'strong', 'T-01 強いチラつき');
r = measure(() => stripes(12.7, 0.03));
a.ok(Math.abs(r.cycles - 12.7) < 0.1, 'T-01 縞 12.7 本');
a.equal(C.levelOf(r), 'weak', 'T-01 弱いチラつき');

/* T-02(R-01): 縞が無い時は、チラつきなしと判定する */
r = measure(() => stripes(0, 0));
a.equal(C.levelOf(r), 'none', 'T-02 チラつきなし');

/* T-02(R-01): 縞ではなく、明るい物が1つ映っているだけの時も、チラつきなしと判定する */
r = measure(() => {
  const signal = new Float32Array(480);
  for (let i = 0; i < 480; i++)
    signal[i] =
      90 +
      (i > 200 && i < 290 ? 80 * Math.sin(((i - 200) / 90) * Math.PI) : 0) +
      (random() - 0.5) * 4;
  return signal;
});
a.equal(C.levelOf(r), 'none', 'T-02 明るい物が1つ');

/* T-03(R-01): 倍音のほうが強くても、元の周波数を答える */
r = measure(() => stripes(10, 0.03, { harmonic: 0.06 }));
a.ok(Math.abs(r.cycles - 10) < 0.2, 'T-03 元の 10 本(' + r.cycles + ')');

/* T-04(R-05): 暗すぎ・明るすぎは判定しない */
a.equal(C.levelOf(measure(() => stripes(3, 0.1, { mean: 5 }))), 'dark', 'T-04 暗すぎ');
a.equal(C.levelOf(measure(() => stripes(3, 0.01, { mean: 250 }))), 'saturated', 'T-04 明るすぎ');
a.equal(C.levelOf(null), 'idle', 'T-04 まだ');

/* T-05(R-03・R-04): 周波数・校正・原因の目安 */
a.equal(C.hertzOf(2.5, 25), 100, 'T-05 2.5 本 / 25ms = 100Hz');
a.equal(C.readoutFromCalibration(3, 120), 25, 'T-05 120Hz で 3 本なら 25ms');
a.equal(C.readoutFromCalibration(100, 100), null, 'T-05 範囲外は null');
a.equal(C.sourceOf(104), 'east');
a.equal(C.sourceOf(118), 'west');
a.equal(C.sourceOf(800), 'pwm');
a.equal(C.sourceOf(200), 'other');
