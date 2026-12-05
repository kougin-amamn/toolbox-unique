/* ビート解析の計算の試験(docs/design/beat-analyzer.md の T-01〜T-07) */
const a = require('assert');
const C = require('../../tools/beat-analyzer/beat-analyzer-core');

/* T-01 拍の添字と位相 */
const beats = [0.5, 1.0, 1.5, 2.2];
a.strictEqual(C.beatIndexOf(beats, 0.2), -1, '最初の拍より前は -1');
a.strictEqual(C.beatIndexOf(beats, 0.5), 0, 'ちょうど拍の時はその拍');
a.strictEqual(C.beatIndexOf(beats, 1.49), 1, '途中は直前の拍');
a.strictEqual(C.beatIndexOf(beats, 9), 3, '最後より後は最後の拍');
a.strictEqual(C.beatIndexOf([], 1), -1, '拍が無い時は -1');
a.ok(Math.abs(C.beatPhaseOf(beats, 1.25) - 0.5) < 1e-9, '拍の間の真ん中は 0.5');
a.ok(Math.abs(C.beatPhaseOf(beats, 1.85) - 0.5) < 1e-9, '間隔が違っても真ん中は 0.5');
a.strictEqual(C.beatPhaseOf(beats, 0.1), null, '最初の拍より前は null');
a.strictEqual(C.beatPhaseOf(beats, 2.5), null, '最後の拍より後は null');

/* T-02 局所テンポと信頼度の区切り */
const tempos = C.localTemposOf(beats);
a.strictEqual(tempos[0], null, '最初の拍は null');
a.ok(Math.abs(tempos[1] - 120) < 1e-9 && Math.abs(tempos[3] - 60 / 0.7) < 1e-9, '間隔から BPM');
a.ok(/own-\d+:40-208$/.test(C.cacheKeyOf('abc')), '鍵に解析器と設定');
a.strictEqual(C.timeTextOf(65.5), '1:05.500', '時刻の書き方');
a.deepStrictEqual(
  [0, 1023, 1024, 1536, 10 * 1024 * 1024, 5.5 * 1024 ** 3, NaN].map(C.bytesTextOf),
  ['0 B', '1023 B', '1.0 KB', '1.5 KB', '10 MB', '5.5 GB', '0 B'],
  'バイト数の書き方',
);

/* T-03 試しの音・WAV・波形の山 */
const click = C.clickTrackOf(120, 20, 44100);
a.strictEqual(click.samples.length, 20 * 44100, '長さ');
a.strictEqual(click.beats.length, 39, '0.5 秒から 0.5 秒ごと');
click.beats.forEach((t, i) => a.ok(Math.abs(t - (0.5 + i * 0.5)) < 1 / 44100, '拍の位置 ' + i));
a.strictEqual(click.samples[Math.round(0.25 * 44100)], 0, '拍の間は無音');
const wav = new DataView(C.wavOf(new Float32Array([0, 1, -1, 0.5]), 44100));
a.strictEqual(
  String.fromCharCode(wav.getUint8(0), wav.getUint8(1), wav.getUint8(2), wav.getUint8(3)),
  'RIFF',
);
a.strictEqual(wav.getUint32(24, true), 44100, '標本化周波数');
a.strictEqual(wav.getUint32(40, true), 8, 'データの長さ');
a.deepStrictEqual([wav.getInt16(46, true), wav.getInt16(48, true)], [32767, -32768], '値の変換');
const peaks = C.peaksOf(new Float32Array([0, 0.5, -0.2, 0.1, -0.9, 0]), 2, 1);
a.deepStrictEqual(Array.from(peaks.max), [0.5, 0.10000000149011612, 0], '山の最大');
a.deepStrictEqual(
  Array.from(peaks.min),
  [0, -0.20000000298023224, -0.8999999761581421],
  '山の最小',
);
a.ok(C.rmsOf(new Float32Array(100)) === 0 && C.rmsOf(click.samples) > 0.01, '実効値');

/* T-04 拍の解析。合成した音(クリック・ドラム・テンポが変わる音・雑音)で、70 ミリ秒以内に合った拍の F 値を見る */
const R = 44100;
function randomOf(seed) {
  return () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296;
}
function beatsAt(from, to, seconds) {
  const beats = [];
  for (let t = 0.5; t < seconds - 0.2; t += 60 / (from + ((to - from) * t) / seconds))
    beats.push(t);
  return beats;
}
/* 音を足す。kick は下がる低い音、snare と hat は雑音 */
function hit(x, time, kind, gain) {
  const start = Math.round(time * R),
    random = randomOf(start + 7);
  for (let i = 0; i < R * 0.15 && start + i < x.length; i++) {
    let v;
    if (kind === 'kick')
      v =
        Math.sin((2 * Math.PI * (50 + 100 * Math.exp(-i / (0.02 * R))) * i) / R) *
        Math.exp(-i / (0.08 * R));
    else if (kind === 'snare') v = (random() * 2 - 1) * Math.exp(-i / (0.04 * R)) * 0.7;
    else v = (random() * 2 - 1) * Math.exp(-i / (0.01 * R)) * 0.4;
    x[start + i] += gain * v;
  }
}
function drumsOf(beats, seconds, noise) {
  const x = new Float32Array(seconds * R),
    random = randomOf(3);
  beats.forEach((t, i) => {
    hit(x, t, 'kick', i % 2 ? 0.5 : 0.8);
    if (i % 2) hit(x, t, 'snare', 0.5);
    hit(x, t, 'hat', 0.3);
    if (i < beats.length - 1) hit(x, (t + beats[i + 1]) / 2, 'hat', 0.25);
  });
  if (noise) for (let i = 0; i < x.length; i++) x[i] += noise * (random() * 2 - 1);
  return x;
}
function scoreOf(found, truth) {
  const used = new Set();
  let hits = 0;
  truth.forEach((t) => {
    const j = found.findIndex((f, k) => !used.has(k) && Math.abs(f - t) <= 0.07);
    if (j >= 0) (used.add(j), hits++);
  });
  const precision = hits / (found.length || 1),
    recall = hits / truth.length;
  return precision + recall ? (2 * precision * recall) / (precision + recall) : 0;
}
const cases = [
  ['クリック 60', C.clickTrackOf(60, 30, R).samples, beatsAt(60, 60, 30), 60],
  ['クリック 120', C.clickTrackOf(120, 30, R).samples, beatsAt(120, 120, 30), 120],
  ['クリック 180', C.clickTrackOf(180, 30, R).samples, beatsAt(180, 180, 30), 180],
  ['ドラム 100', drumsOf(beatsAt(100, 100, 30), 30), beatsAt(100, 100, 30), 100],
  ['ドラム 174', drumsOf(beatsAt(174, 174, 30), 30), beatsAt(174, 174, 30), 174],
  ['ドラム 120 と雑音', drumsOf(beatsAt(120, 120, 30), 30, 0.1), beatsAt(120, 120, 30), 120],
  ['ドラム 110→125', drumsOf(beatsAt(110, 125, 40), 40), beatsAt(110, 125, 40), null],
];
cases.forEach(([name, samples, truth, bpm]) => {
  const r = C.rhythmOf(samples);
  const score = scoreOf(r.beats, truth);
  a.ok(score >= 0.95, `${name}: F 値 ${score.toFixed(3)}`);
  if (bpm) a.ok(Math.abs(r.bpm - bpm) < 1, `${name}: BPM ${r.bpm.toFixed(2)}`);
  a.strictEqual(r.strengths.length, r.beats.length, `${name}: 拍ごとの強さ`);
  if (bpm) {
    const spans = r.beats.slice(1).map((t, i) => t - r.beats[i]),
      average = spans.reduce((x, y) => x + y, 0) / spans.length,
      spread = Math.sqrt(spans.reduce((x, y) => x + (y - average) ** 2, 0) / spans.length);
    a.ok(spread < 0.003, `${name}: 拍の間隔のばらつき ${(spread * 1000).toFixed(2)}ms`);
  }
  const late = r.beats.map(
    (t) => t - truth.reduce((m, u) => (Math.abs(u - t) < Math.abs(m - t) ? u : m)),
  );
  const mean = late.reduce((x, y) => x + y, 0) / late.length;
  a.ok(Math.abs(mean) < 0.01, `${name}: 拍の時刻のずれ ${(mean * 1000).toFixed(1)}ms`);
});

/* T-07 ドラムの優先。ドラム(100 BPM)より大きな音で、付点 8 分(133 BPM の間隔)に鳴る旋律があっても、ドラムの拍を取る */
function leadOf(seconds, step, gain) {
  const x = new Float32Array(seconds * R),
    notes = [220, 262, 330, 392, 294];
  let k = 0;
  for (let t = 0.65; t < seconds - 1; t += step) {
    const start = Math.round(t * R),
      length = Math.round(step * 0.9 * R),
      freq = notes[k++ % notes.length];
    for (let i = 0; i < length && start + i < x.length; i++) {
      const u = i / R,
        envelope = Math.min(1, u / 0.005) * Math.min(1, (step * 0.9 - u) / 0.02);
      let v = 0;
      for (let h = 1; h <= 6; h++) v += Math.sin(2 * Math.PI * freq * h * u) / h;
      x[start + i] += gain * envelope * v * 0.4;
    }
  }
  return x;
}
{
  const truth = beatsAt(100, 100, 30),
    lead = leadOf(30, 0.45, 2),
    x = drumsOf(truth, 30).map((v, i) => v + lead[i]);
  const r = C.rhythmOf(x);
  a.ok(r.drums, 'ドラムがあると分かる');
  a.ok(
    scoreOf(r.beats, truth) >= 0.95 && Math.abs(r.bpm - 100) < 1,
    `ドラムの拍を取る(${r.bpm.toFixed(1)} BPM)`,
  );
  a.ok(!C.onsetEnvelopeOf(lead).drums, '旋律だけならドラムは無い');
}

/* T-05 刻みの見直し(作った立ち上がりで)。遅すぎて真ん中にも強い音があれば倍、速すぎて1つおきが弱ければ半分 */
{
  const envelopeOf = (period, value) =>
    Float32Array.from({ length: 2400 }, (_, f) => (f % period === 0 ? value(f / period) : 0));
  const framesOf = (period) => Array.from({ length: 2400 / period }, (_, i) => i * period);
  /* 周期 100 フレーム(約 60 BPM) */
  const slow = (middle) => envelopeOf(50, (k) => (k % 2 ? middle : 1));
  a.strictEqual(C.revisedPeriodOf(slow(0.8), framesOf(100), 100), 50, '真ん中が強ければ倍の速さ');
  a.strictEqual(C.revisedPeriodOf(slow(0.3), framesOf(100), 100), null, '真ん中が弱ければそのまま');
  /* 周期 30 フレーム(約 200 BPM) */
  const fast = (weak) => envelopeOf(30, (k) => (k % 2 ? weak : 1));
  a.strictEqual(C.revisedPeriodOf(fast(0.3), framesOf(30), 30), 60, '1つおきが弱ければ半分の速さ');
  a.strictEqual(C.revisedPeriodOf(fast(0.9), framesOf(30), 30), null, '強さがそろえばそのまま');
  /* 80〜160 BPM の中は見直さない(周期 50 フレームは約 120 BPM) */
  a.strictEqual(
    C.revisedPeriodOf(
      envelopeOf(25, () => 1),
      framesOf(50),
      50,
    ),
    null,
    '120 BPM はそのまま',
  );
}

/* T-06 刻みの切り替え(画面のボタン) */
{
  const b = [1, 2, 3, 4, 5];
  a.deepStrictEqual(
    C.beatsAtLevel(b, [1, 1, 1, 1, 1], 1),
    [1, 1.5, 2, 2.5, 3, 3.5, 4, 4.5, 5],
    '倍',
  );
  a.deepStrictEqual(C.beatsAtLevel(b, [1, 3, 1, 3, 1], -1), [2, 4], '半分は強い側');
  a.deepStrictEqual(C.beatsAtLevel(b, [3, 1, 3, 1, 3], -1), [1, 3, 5], '半分は強い側(偶数)');
  a.deepStrictEqual(C.beatsAtLevel(b, [], 0), b, 'そのまま');
  a.strictEqual(C.bpmOf([0, 0.5, 1, 1.5]), 120, '平均の間隔から BPM');
}

const tone = C.rhythmOf(
  new Float32Array(10 * R).map((_, i) => 0.3 * Math.sin((2 * Math.PI * 440 * i) / R)),
);
a.strictEqual(tone.beats.length, 0, '続く正弦波には拍が無い');
a.strictEqual(C.rhythmOf(new Float32Array(R)).beats.length, 0, '短すぎると拍が無い');
