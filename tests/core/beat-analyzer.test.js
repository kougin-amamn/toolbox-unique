/* ビート解析の計算の試験(docs/design/beat-analyzer.md の T-01〜T-03) */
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
a.deepStrictEqual(
  [0, 0.99, 1, 1.5, 1.51, 3.5, 3.6, 5.32, NaN].map(C.confidenceLevelOf),
  ['very-low', 'very-low', 'low', 'low', 'good', 'good', 'excellent', 'excellent', 'very-low'],
  'Essentia の区切り',
);
a.ok(
  /multifeature/.test(C.cacheKeyOf('abc')) && /0\.1\.3/.test(C.cacheKeyOf('abc')),
  '鍵に解析器と設定',
);
a.strictEqual(C.timeTextOf(65.5), '1:05.500', '時刻の書き方');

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

/* Essentia の呼び出し(本物の代わりで、呼び方と後片付けを確かめる) */
const deleted = [];
const vector = (data, name) => ({ data, delete: () => deleted.push(name) });
class Fake {
  constructor(m) {
    this.m = m;
  }
  arrayToVector(x) {
    return vector(x, 'signal');
  }
  vectorToArray(v) {
    return v.data;
  }
  RhythmExtractor2013(signal, max, method, min) {
    this.args = [max, method, min];
    return {
      bpm: 120,
      confidence: 4,
      ticks: vector(new Float32Array([0.5, 1]), 'ticks'),
      estimates: vector(new Float32Array([120]), 'estimates'),
      bpmIntervals: vector(new Float32Array([0.5]), 'intervals'),
    };
  }
}
const fake = new Fake();
const r = C.rhythmOf(fake, new Float32Array(10));
a.deepStrictEqual(fake.args, [208, 'multifeature', 40], '仕様書の呼び方');
a.deepStrictEqual(r, { bpm: 120, confidence: 4, beats: [0.5, 1], estimates: [120] }, '結果');
a.deepStrictEqual(
  deleted.sort(),
  ['estimates', 'intervals', 'signal', 'ticks'],
  '使い終えたベクトルを消す',
);

(async () => {
  const fromObject = await C.essentiaOf({ ok: 1 }, { Essentia: Fake });
  a.deepStrictEqual(fromObject.m, { ok: 1 }, 'UMD 版(物)から作る');
  const fromFunction = await C.essentiaOf(() => Promise.resolve({ ok: 2 }), Fake);
  a.deepStrictEqual(fromFunction.m, { ok: 2 }, 'web 版(Promise を返す関数)から作る');
  const fromSpace = await C.essentiaOf({ EssentiaWASM: { ok: 3 } }, { default: Fake });
  a.deepStrictEqual(fromSpace.m, { ok: 3 }, '名前空間から作る');
  await C.essentiaOf(undefined, Fake).then(
    () => a.fail('無いのに作れた'),
    () => {},
  );
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
