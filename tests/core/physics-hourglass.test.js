/* 物理演算の砂時計の計算の試験(docs/design/physics-hourglass.md の T-01〜T-03) */
const a = require('assert');
const C = require('../../tools/physics-hourglass/physics-hourglass-core.js');
const parts = require('../../tools/physics-hourglass/physics-hourglass-model.json');

/* 直立のまま全部落ちるまで進め、かかった秒を返す */
function pourOut(s) {
  for (let i = 0; i < 9000 && !s.isDone(); i++) s.step(0, 1, 0);
  a.ok(s.isDone(), 'T-01 全部落ちる');
  return s.secondsOf();
}

/* T-01: 下にたまった状態で始まり、ひっくり返すと約3分で落ち、器の外に出る粒が無い */
for (const level of C.LEVELS) {
  const s = C.createSimulation(level);
  a.ok(s.isDone(), `T-01 ${level.name}: 初めは全部下にある`);
  a.equal(s.countOutside(), 0, `T-01 ${level.name}: 初めに外に出た粒が無い`);
  /* 最後まで落とすのはいちばん粗い段だけ。細かい段は時間がかかるので、5〜11秒の流れの速さから見積もる */
  if (level.name !== 'coarse') {
    s.flip(1.36);
    for (let i = 0; i < 150; i++) s.step(0, 1, 0);
    const early = s.releasedOf();
    for (let i = 0; i < 180; i++) s.step(0, 1, 0);
    const seconds = level.count / ((s.releasedOf() - early) / 6);
    a.ok(
      seconds > 150 && seconds < 210,
      `T-01 ${level.name}: 約3分の見込み(${seconds.toFixed(0)}秒)`,
    );
    a.equal(s.countOutside(), 0, `T-01 ${level.name}: 外に出た粒が無い`);
    continue;
  }
  s.flip(1.36);
  a.equal(s.releasedOf(), 0, 'T-01 ひっくり返すと全部上にある');
  const seconds = pourOut(s);
  a.ok(seconds > 165 && seconds < 195, `T-01 約3分で落ちる(${seconds.toFixed(0)}秒)`);
  a.equal(s.countOutside(), 0, 'T-01 外に出た粒が無い');
  for (let i = 0; i < 200; i++) s.step(0, 1, 0);
  a.ok(s.isResting(), 'T-01 落ち着いたら計算を休む');
}

/* T-02: どの細かさでも、大きく傾けて揺らしても、途中でひっくり返しても外に出ない */
for (const level of C.LEVELS) {
  const count = level.count,
    t = C.createSimulation(level);
  t.flip(1.36);
  for (let i = 0; i < 120; i++) t.step(Math.sin(i) * 0.32, i % 2 ? 1.15 : 0.9, 0);
  a.equal(t.countOutside(), 0, `T-02 ${count}粒を揺らしても外に出ない`);
  const fallen = t.releasedOf();
  a.ok(fallen > 0 && fallen < count, `T-02 ${count}粒で砂が落ちる`);
  t.flip(1.36);
  a.ok(
    Math.abs(t.releasedOf() - (count - fallen)) <= 1,
    `T-02 ${count}粒: 途中で返すと上下が入れ替わる`,
  );
  for (let i = 0; i < 60; i++) t.step(0, 1, 0);
  a.equal(t.countOutside(), 0, `T-02 ${count}粒: 途中で返しても外に出ない`);
}

/* T-07: 遅い端末ほど粗い段を選ぶ */
a.equal(C.levelFor(1), 0, 'T-07 速い端末はいちばん細かい');
a.equal(C.levelFor(6), 2, 'T-07 中くらいの端末');
a.equal(C.levelFor(50), C.LEVELS.length - 1, 'T-07 遅い端末はいちばん粗い');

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
