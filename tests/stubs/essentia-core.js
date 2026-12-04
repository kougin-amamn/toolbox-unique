/* 試験用の Essentia.js の代わり。RhythmExtractor2013 だけを、音の頭(エネルギーの立ち上がり)を拾う簡単な方法でまねる。
   試しの音(クリック)では拍が取れるが、曲の解析の質は本物とは比べられない */
self.Essentia = class {
  constructor(wasm) {
    if (!wasm || !wasm.stub) throw new Error('WASM が無い');
    this.version = 'stub';
  }
  arrayToVector(array) {
    return { data: Float32Array.from(array), delete() {} };
  }
  vectorToArray(vector) {
    return vector.data;
  }
  RhythmExtractor2013(signal, maxTempo, method, minTempo) {
    if (method !== 'multifeature' || maxTempo !== 208 || minTempo !== 40)
      throw new Error('設定が違う');
    const x = signal.data,
      hop = 441,
      ticks = [];
    let peak = 0;
    for (let i = 0; i < x.length; i++) peak = Math.max(peak, Math.abs(x[i]));
    let before = 0;
    for (let start = 0; start + hop <= x.length; start += hop) {
      let sum = 0;
      for (let i = start; i < start + hop; i++) sum += x[i] * x[i];
      const level = Math.sqrt(sum / hop);
      if (level > peak * 0.1 && before <= peak * 0.1) {
        let i = start;
        while (i < start + hop && Math.abs(x[i]) < peak * 0.05) i++;
        ticks.push(i / 44100);
      }
      before = level;
    }
    const spans = ticks
      .slice(1)
      .map((t, i) => t - ticks[i])
      .sort((a, b) => a - b);
    const bpm = spans.length ? 60 / spans[spans.length >> 1] : 0;
    const vector = (a) => ({ data: Float32Array.from(a), delete() {} });
    return {
      bpm,
      ticks: vector(ticks),
      confidence: spans.length ? 3.9 : 0,
      estimates: vector(spans.map((s) => 60 / s)),
      bpmIntervals: vector(spans),
    };
  }
  shutdown() {}
  delete() {}
};
