/* ビート解析の計算(DOM を使わない)。画面・Worker・Node の試験から使う。
   拍の添字と位相、局所テンポ、波形の山、試しの音、WAV、信頼度の区切り、Essentia の呼び出し */
(function (root) {
  'use strict';

  var ESSENTIA_VERSION = '0.1.3';
  var SAMPLE_RATE = 44100; // RhythmExtractor2013 が求める標本化周波数
  var MIN_TEMPO = 40,
    MAX_TEMPO = 208;

  /* 直前の拍の添字(二分探索)。最初の拍より前は -1 */
  function beatIndexOf(beats, time) {
    var low = 0,
      high = beats.length - 1,
      found = -1;
    while (low <= high) {
      var middle = (low + high) >> 1;
      if (beats[middle] <= time) {
        found = middle;
        low = middle + 1;
      } else high = middle - 1;
    }
    return found;
  }

  /* 拍と拍の間の位相(0〜1)。最初の拍より前・最後の拍より後は null */
  function beatPhaseOf(beats, time) {
    var i = beatIndexOf(beats, time);
    if (i < 0 || i >= beats.length - 1) return null;
    var span = beats[i + 1] - beats[i];
    return span > 0 ? (time - beats[i]) / span : null;
  }

  /* 拍ごとの局所の BPM(前の拍との間隔から)。最初の拍は null */
  function localTemposOf(beats) {
    return beats.map(function (t, i) {
      var span = i > 0 ? t - beats[i - 1] : 0;
      return span > 0 ? 60 / span : null;
    });
  }

  /* step 秒ごとの最小と最大(波形の表示用) */
  function peaksOf(samples, rate, step) {
    var size = Math.max(1, Math.round(rate * step)),
      count = Math.ceil(samples.length / size),
      min = new Float32Array(count),
      max = new Float32Array(count);
    for (var c = 0; c < count; c++) {
      var low = 0,
        high = 0,
        end = Math.min(samples.length, (c + 1) * size);
      for (var i = c * size; i < end; i++) {
        var v = samples[i];
        if (v < low) low = v;
        if (v > high) high = v;
      }
      min[c] = low;
      max[c] = high;
    }
    return { min: min, max: max, step: size / rate };
  }

  /* 実効値(無音かを見る) */
  function rmsOf(samples) {
    var sum = 0;
    for (var i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
    return samples.length ? Math.sqrt(sum / samples.length) : 0;
  }

  /* 試しの音: 0.5 秒から bpm の間隔で、短く減衰する音を並べる。4拍ごとに少し高く強い音 */
  function clickTrackOf(bpm, seconds, rate) {
    var samples = new Float32Array(Math.round(seconds * rate)),
      beats = [],
      span = 60 / bpm,
      length = Math.round(0.06 * rate);
    for (var t = 0.5, n = 0; t < seconds - 0.1; t += span, n++) {
      var start = Math.round(t * rate),
        accent = n % 4 === 0,
        pitch = accent ? 1500 : 1000,
        gain = accent ? 0.8 : 0.55;
      beats.push(start / rate);
      for (var i = 0; i < length && start + i < samples.length; i++)
        samples[start + i] =
          gain * Math.exp(-i / (0.012 * rate)) * Math.sin((2 * Math.PI * pitch * i) / rate);
    }
    return { samples: samples, beats: beats, rate: rate };
  }

  /* 16 ビット・モノラルの WAV */
  function wavOf(samples, rate) {
    var buffer = new ArrayBuffer(44 + samples.length * 2),
      view = new DataView(buffer);
    function text(offset, value) {
      for (var i = 0; i < value.length; i++) view.setUint8(offset + i, value.charCodeAt(i));
    }
    text(0, 'RIFF');
    view.setUint32(4, 36 + samples.length * 2, true);
    text(8, 'WAVE');
    text(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, rate, true);
    view.setUint32(28, rate * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    text(36, 'data');
    view.setUint32(40, samples.length * 2, true);
    for (var i = 0; i < samples.length; i++) {
      var v = Math.max(-1, Math.min(1, samples[i]));
      view.setInt16(44 + i * 2, v < 0 ? v * 0x8000 : v * 0x7fff, true);
    }
    return buffer;
  }

  /* Essentia の BeatTrackerMultiFeature の説明にある区切り */
  function confidenceLevelOf(value) {
    if (!(value >= 1)) return 'very-low';
    if (value <= 1.5) return 'low';
    if (value <= 3.5) return 'good';
    return 'excellent';
  }

  /* キャッシュの鍵。解析器か設定が変われば、別の鍵になる */
  function cacheKeyOf(hash) {
    return [
      hash,
      'essentia-' + ESSENTIA_VERSION,
      'RhythmExtractor2013',
      'multifeature',
      MIN_TEMPO + '-' + MAX_TEMPO,
    ].join(':');
  }

  /* 秒を「分:秒.ミリ秒」に */
  function timeTextOf(seconds) {
    var minutes = Math.floor(seconds / 60),
      rest = seconds - minutes * 60;
    return minutes + ':' + (rest < 10 ? '0' : '') + rest.toFixed(3);
  }

  /* Essentia の読み込み結果(関数・Promise・名前空間のどれでも)から、インスタンスを作る */
  function essentiaOf(wasm, core) {
    var Essentia = core && (core.Essentia || core.default || core);
    if (wasm && wasm.EssentiaWASM) wasm = wasm.EssentiaWASM;
    if (typeof Essentia !== 'function' || !wasm)
      return Promise.reject(new Error('Essentia が無い'));
    var made = typeof wasm === 'function' ? wasm() : wasm;
    if (made && typeof made.then === 'function' && typeof wasm === 'function')
      return made.then(function (module) {
        return new Essentia(module);
      });
    return Promise.resolve(new Essentia(made));
  }

  /* 44.1kHz・モノラルの信号の拍を解析する(仕様書のとおり multifeature・40〜208 BPM) */
  function rhythmOf(essentia, samples) {
    var vector = essentia.arrayToVector(samples),
      result = null;
    try {
      result = essentia.RhythmExtractor2013(vector, MAX_TEMPO, 'multifeature', MIN_TEMPO);
      return {
        bpm: result.bpm,
        confidence: result.confidence,
        beats: Array.prototype.slice.call(essentia.vectorToArray(result.ticks)),
        estimates: Array.prototype.slice.call(essentia.vectorToArray(result.estimates)),
      };
    } finally {
      [vector]
        .concat(result ? [result.ticks, result.estimates, result.bpmIntervals] : [])
        .forEach(function (v) {
          if (v && typeof v.delete === 'function') v.delete();
        });
    }
  }

  var api = {
    ESSENTIA_VERSION: ESSENTIA_VERSION,
    SAMPLE_RATE: SAMPLE_RATE,
    MIN_TEMPO: MIN_TEMPO,
    MAX_TEMPO: MAX_TEMPO,
    beatIndexOf: beatIndexOf,
    beatPhaseOf: beatPhaseOf,
    localTemposOf: localTemposOf,
    peaksOf: peaksOf,
    rmsOf: rmsOf,
    clickTrackOf: clickTrackOf,
    wavOf: wavOf,
    confidenceLevelOf: confidenceLevelOf,
    cacheKeyOf: cacheKeyOf,
    timeTextOf: timeTextOf,
    essentiaOf: essentiaOf,
    rhythmOf: rhythmOf,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.BeatCore = api;
})(typeof self !== 'undefined' ? self : this);
