/* オルゴールの計算の試験(docs/design/music-box.md の T-01〜T-06) */
const a = require('assert');
const C = require('../../tools/music-box/music-box-core.js');
const at = (card, row, tooth) => card.rows[row][tooth];

/* T-01 */
const empty = C.createCard('a', 'A');
const one = C.toggleCell(empty, 3, 2);
a.equal(at(empty, 3, 2), '0', 'T-01 元のカードを変えない');
let card = one;
const seen = [1, 2, 3].map(() => {
  const now = at(card, 3, 2);
  card = C.toggleCell(card, 3, 2);
  return now;
});
a.deepEqual(seen.concat(at(card, 3, 2)), ['1', '2', '3', '2'], 'T-01 穴→テープ→開け直し→テープ');

/* T-02 */
const tune = [
  [0, 1],
  [2, 5],
  [2, 9],
  [7, 3],
].reduce((c, [r, t]) => C.toggleCell(c, r, t), empty);
const names = (list) => list.map((x) => x.row + ':' + x.tooth).join(' ');
a.equal(names(C.crossingsOf(tune, -1, 8)), '0:1 2:5 2:9 7:3', 'T-02 一度に進めても飛ばさない');
let steps = [];
for (let i = -10; i < 80; i++) steps = steps.concat(C.crossingsOf(tune, i / 10, (i + 1) / 10));
a.equal(names(steps), '0:1 2:5 2:9 7:3', 'T-02 分けても1回ずつ');
a.equal(names(C.crossingsOf(tune, 8, -1)), '7:3 2:5 2:9 0:1', 'T-02 逆回し');
a.equal(C.crossingsOf(tune, 2, 2).length, 0, 'T-02 止まっていれば鳴らない');
a.equal(C.crossingsOf(tune, 1, 3)[0].ratio, 0.5, 'T-02 通った所');
a.equal(C.crossingsOf(C.toggleCell(one, 3, 2), 0, 8).length, 0, 'T-02 テープは鳴らない');

/* T-03・T-04 */
a.equal(C.turnOf(350, 10), 20, 'T-03 右回りの境目');
a.equal(C.turnOf(10, 350), -20, 'T-03 左回りの境目');
a.equal(C.canPluck(1, 1.1), false, 'T-04 0.12 秒より前');
a.equal(C.canPluck(1, 1.13), true, 'T-04 0.12 秒より後');
a.equal(C.canPluck(null, 0), true, 'T-04 初めて');

/* T-05 */
a.deepEqual(C.parseCard(JSON.parse(JSON.stringify(tune))), tune, 'T-05 保存して戻す');
for (const bad of [
  null,
  1,
  {},
  { ...tune, rows: tune.rows.slice(1) },
  { ...tune, rows: tune.rows.map(() => '9') },
])
  a.equal(C.parseCard(bad), null, 'T-05 形が違う');

/* T-06 */
a.ok(Math.abs(C.frequencyOf(0) - 523.25) < 2, 'T-06 低い端は C5');
a.ok(Math.abs(C.frequencyOf(14) - 2093) < 8, 'T-06 高い端は C7');
for (let tooth = 0; tooth < C.TEETH; tooth++) {
  const tone = C.toneOf(tooth, 48000);
  const peak = tone.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
  a.ok(peak > 0.1 && peak <= 1, `T-06 ${tooth}: 大きさ`);
  a.equal(tone[0], 0, `T-06 ${tooth}: 0 から始まる`);
  a.ok(
    tone.slice(-480).every((v) => Math.abs(v) < 0.002),
    `T-06 ${tooth}: 終わりが静か`,
  );
  a.deepEqual(C.toneOf(tooth, 48000), tone, `T-06 ${tooth}: いつも同じ音`);
}

/* T-05 見本 */
const samples = require('../../tools/music-box/music-box-cards.json');
a.equal(samples[0].id, 'twinkle', 'T-05 見本の id');
for (const sample of samples) {
  a.ok(C.parseCard(sample), `T-05 ${sample.name}: 形が正しい`);
  const holes = sample.rows.join('').split('').filter(C.isHole).length;
  a.ok(holes >= 42, `T-05 ${sample.name}: 穴の数(${holes})`);
}

/* T-05 保存した文を読む */
const saved = { version: 1, cards: [tune], current: 'a', volume: 60, guide: 2 };
a.deepEqual(
  C.parseSave(JSON.stringify(saved)),
  { cards: [tune], current: 'a', volume: 60, guide: 2 },
  'T-05 正しい保存',
);
for (const [what, text] of [
  ['途中で切れた文', '{'],
  ['null', 'null'],
  ['新しい版', JSON.stringify({ ...saved, version: 2 })],
  ['壊れた1枚', JSON.stringify({ ...saved, cards: [tune, { id: 'b' }] })],
  ['音量が数でない', JSON.stringify({ ...saved, volume: 'x' })],
])
  a.equal(C.parseSave(text), null, `T-05 ${what}`);
