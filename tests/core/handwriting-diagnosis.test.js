/* 筆跡診断の計算の試験(docs/design/handwriting-diagnosis.md の T-01〜T-07) */
const a = require('assert');
const C = require('../../tools/handwriting-diagnosis/handwriting-diagnosis-core');
const data = require('../../tools/handwriting-diagnosis/handwriting-diagnosis-data.json');
const task = (id) => data.tasks.find((t) => t.id === id);

/* 折れ線 corners([[x, y], …])を、一定の速さ(枠/秒)でなぞった1画を作る。時刻は start(ミリ秒)から */
function stroke(corners, options = {}) {
  const speed = options.speed || 1.5,
    step = 8,
    points = [];
  let t = options.start || 0;
  for (let i = 1; i < corners.length; i++) {
    const [x0, y0] = corners[i - 1],
      [x1, y1] = corners[i];
    const length = Math.hypot(x1 - x0, y1 - y0),
      count = Math.max(2, Math.round(((length / speed) * 1000) / step));
    for (let k = i === 1 ? 0 : 1; k <= count; k++) {
      const r = k / count;
      points.push({
        x: x0 + (x1 - x0) * r,
        y: y0 + (y1 - y0) * r,
        t: t + (((k * length) / speed) * 1000) / count,
        p: options.pressure ? options.pressure(points.length) : 0.5,
      });
    }
    t += (length / speed) * 1000;
  }
  return { type: options.type || 'touch', points };
}

/* 手本の画を、枠の中(0.2〜0.8)に置いて順に書く。画の間は 200 ミリ秒 */
function write(model, options = {}) {
  let t = 0;
  const order = options.order || model.map((m, i) => i);
  return order.map((i) => {
    const m = model[i];
    const place = ([x, y]) => [0.2 + x * 0.6, 0.2 + y * 0.6];
    let corners = [m.from].concat(m.via || [], [m.to]).map(place);
    if (options.shape) corners = options.shape(i, corners) || corners;
    const s = stroke(corners, { start: t, ...options });
    t = s.points[s.points.length - 1].t + 200;
    return s;
  });
}

/* T-01(R-06): 手本どおりに書いた字は、手本の画と正しく対応する */
['ei', 'kuchi', 'mei'].forEach((id) => {
  const m = C.matchModel(write(task(id).strokes), task(id).strokes);
  a.ok(m.matched, 'T-01 ' + id + ' が対応する');
  a.deepEqual(
    m.order,
    task(id).strokes.map((s, i) => i),
    'T-01 ' + id + ' の順番',
  );
});

/* T-02(R-06): 書き順を入れ替えると、筆順に違う画が出て、ほかの項目は測れる */
let r = C.analyzeTask(task('kuchi'), write(task('kuchi').strokes, { order: [1, 0, 2] }));
a.ok(r.match.matched, 'T-02 入れ替えても対応する');
a.deepEqual(r.values.order, [1, 2], 'T-02 1画目と2画目が手本と違う');
a.ok(typeof r.values.join === 'number', 'T-02 接筆は測れる');

/* T-03(R-06): 画数が違うと、字の形の項目が理由付きで測れない */
r = C.analyzeTask(task('kuchi'), write(task('kuchi').strokes).slice(0, 2));
a.equal(r.match.matched, false);
a.equal(r.match.reason, 'stroke-count', 'T-03 画数の違い');
let summary = C.summarize([r], data);
a.equal(summary.join.value, null);
a.equal(summary.join.reason, 'stroke-count', 'T-03 接筆の理由');

/* T-04(R-03): 値が思った向きに変わる */
const slanted = C.analyzeTask(
  task('kuchi'),
  write(task('kuchi').strokes, {
    shape: (i, c) =>
      i === 2
        ? [c[0], [c[1][0], c[1][1] - (c[1][0] - c[0][0]) * Math.tan((10 * Math.PI) / 180)]]
        : null,
  }),
);
a.ok(
  Math.abs(slanted.values.slants[1] - 10) < 1,
  'T-04 3画目の右上がり 10 度(' + slanted.values.slants[1] + ')',
);
const slow = C.analyzeTask(task('kuchi'), write(task('kuchi').strokes, { speed: 0.8 }));
const fast = C.analyzeTask(task('kuchi'), write(task('kuchi').strokes, { speed: 2.5 }));
a.ok(fast.values.speed > slow.values.speed * 2, 'T-04 速い線ほど速さが大きい');
/* 角を丸くした「口」は、角張った「口」より転折の値が大きい */
const round = C.analyzeTask(
  task('kuchi'),
  write(task('kuchi').strokes, {
    shape: (i, c) => {
      if (i !== 1) return null;
      const [s, k, e] = c,
        arc = [];
      for (let q = 0; q <= 8; q++) {
        const th = (q / 8) * (Math.PI / 2),
          rr = 0.12;
        arc.push([k[0] - rr + rr * Math.sin(th), k[1] + rr - rr * Math.cos(th)]);
      }
      return [s, ...arc, e];
    },
  }),
);
const sharp = C.analyzeTask(task('kuchi'), write(task('kuchi').strokes));
a.ok(
  round.values.corner > sharp.values.corner,
  'T-04 丸い角ほど転折が大きい(' + sharp.values.corner + ' < ' + round.values.corner + ')',
);
/* 2画目を右から書き始めると接筆が開き、左から書き始めると閉じる */
const open = C.analyzeTask(
  task('kuchi'),
  write(task('kuchi').strokes, {
    shape: (i, c) => (i === 1 ? [[c[0][0] + 0.05, c[0][1]], c[1], c[2]] : null),
  }),
);
const closed = C.analyzeTask(
  task('kuchi'),
  write(task('kuchi').strokes, {
    shape: (i, c) => (i === 1 ? [[c[0][0] - 0.03, c[0][1]], c[1], c[2]] : null),
  }),
);
a.ok(open.values.join > 0.03, 'T-04 開く接筆は正');
a.ok(closed.values.join < 0, 'T-04 閉じる接筆は負');

/* T-05(R-05): 圧力が一定なら筆圧は測れず、変化すれば測れる */
const flat = C.analyzeTask(task('kuchi'), write(task('kuchi').strokes, { type: 'pen' }));
a.equal(C.summarize([flat], data).pressure.reason, 'no-pressure', 'T-05 一定の圧力');
const pressed = C.analyzeTask(
  task('kuchi'),
  write(task('kuchi').strokes, { type: 'pen', pressure: (n) => 0.3 + (n % 20) / 50 }),
);
a.ok(C.summarize([pressed], data).pressure.value > 0, 'T-05 変化する圧力');
const finger = C.analyzeTask(
  task('kuchi'),
  write(task('kuchi').strokes, { pressure: (n) => (n % 2 ? 0.2 : 0.8) }),
);
a.equal(C.summarize([finger], data).pressure.reason, 'no-pressure', 'T-05 指の時は測らない');

/* T-06(R-03): 3字の名前が3つに分かれ、字間と並びが出る */
let t = 0;
const name = [];
[0, 0.5, 1.0].forEach((x0) => {
  [
    [
      [x0, 0.1],
      [x0 + 0.35, 0.1],
    ],
    [
      [x0 + 0.17, 0.1],
      [x0 + 0.17, 0.45],
    ],
    [
      [x0, 0.45],
      [x0 + 0.35, 0.45],
    ],
  ].forEach((c) => {
    const s = stroke(c, { start: t });
    t = s.points[s.points.length - 1].t + 150;
    name.push(s);
  });
});
a.equal(C.splitName(name).length, 3, 'T-06 3字に分かれる');
const named = C.analyzeTask(task('name'), name);
a.ok(
  Math.abs(named.values.spacing - 0.15 / 0.35) < 0.05,
  'T-06 字間(' + named.values.spacing + ')',
);
a.ok(named.values.lineWobble < 0.01, 'T-06 並びはまっすぐ');

/* T-07(R-04): 診断は、どちら寄りの大きい順に最大5個で、0.3 以下を選ばない */
const fake = {};
data.items.forEach(
  (item, i) => (fake[item.id] = { lean: [0.9, -0.8, 0.2, 0.7, -0.6, 0.5, 0.31, -0.95, 0][i % 9] }),
);
const readings = C.readingsOf(fake, data);
a.ok(readings.length <= 5, 'T-07 最大5個');
readings.forEach((x, i) => {
  a.ok(Math.abs(x.lean) > 0.3, 'T-07 0.3 より大きい');
  if (i) a.ok(Math.abs(readings[i - 1].lean) >= Math.abs(x.lean), 'T-07 大きい順');
  a.equal(x.side, x.lean > 0 ? 'high' : 'low');
});

/* 4つ全部を書いた時に、どの項目も値か理由のどちらかがある */
const all = ['ei', 'kuchi', 'mei']
  .map((id) => C.analyzeTask(task(id), write(task(id).strokes)))
  .concat(named);
summary = C.summarize(all, data);
data.items.forEach((item) => {
  if (item.id === 'order') return a.ok(summary.order.list.length === 3, '筆順は3つのお題');
  const e = summary[item.id];
  a.ok(e.value !== null || e.reason, item.id + ' は値か理由がある');
});
a.ok(
  summary.slant.value !== null && summary.corner.value !== null && summary.radical.value !== null,
  '主な項目が測れる',
);
