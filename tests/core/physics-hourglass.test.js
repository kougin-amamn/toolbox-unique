/* 物理演算の砂時計の計算の試験(docs/design/physics-hourglass.md の T-01〜T-03) */
const a = require('assert');
const C = require('../../tools/physics-hourglass/physics-hourglass-core.js');
const parts = require('../../tools/physics-hourglass/physics-hourglass-model.json');

/* T-01: 既定の粒の数を最後まで落とすと約3分で、器の外に出る粒が無い */
const s = C.createSimulation(C.DEFAULT_COUNT);
let done = 0;
for (let i = 0; i < 9000 && !s.isFinished(); i++) {
  s.step(0, 1, 0);
  if (!done && s.releasedOf() === s.count) done = s.secondsOf();
}
a.ok(s.isFinished(), 'T-01 全部落ちて終わる');
a.ok(done > 165 && done < 195, `T-01 約3分で落ちる(${done.toFixed(0)}秒)`);
a.equal(s.countOutside(), 0, 'T-01 外に出た粒が無い');

/* T-02: 粒の数の上限・下限で詰められ、大きく傾けて揺らしても外に出ない */
for (const count of [C.MIN_COUNT, C.MAX_COUNT]) {
  const t = C.createSimulation(count);
  for (let i = 0; i < 600; i++) t.step(Math.sin(i) * 0.32, i % 2 ? 1.15 : 0.9, 0);
  a.equal(t.countOutside(), 0, `T-02 ${count}粒を揺らしても外に出ない`);
  a.ok(t.releasedOf() > 0, `T-02 ${count}粒で砂が落ちる`);
}

/* T-03: 部品の立体は、16ビットの番号に収まり、法線の長さが 1 で、横の面が外を向く */
for (const part of parts) {
  const m = C.latheMeshOf(part.profile, 24, 35, part.at);
  a.ok(m.vertices.length / 6 < 65536, `T-03 ${part.name} の点の数`);
  a.ok(Math.max(...m.indices) < m.vertices.length / 6, `T-03 ${part.name} の番号`);
  for (let i = 0; i < m.vertices.length; i += 6)
    a.ok(
      Math.abs(Math.hypot(...m.vertices.slice(i + 3, i + 6)) - 1) < 1e-4,
      `T-03 ${part.name} の法線`,
    );
}
const glass = parts.find((p) => p.material === 'glass');
const m = C.latheMeshOf(glass.profile, 24, 35, glass.at);
let widest = 0;
for (let i = 0; i < m.vertices.length; i += 6) if (m.vertices[i] > m.vertices[widest]) widest = i;
a.ok(m.vertices[widest + 3] > 0.9, 'T-03 ガラスのいちばん太い所は外を向く');
