/* チラつきチェッカーの計算(画面に依存せず Node で試せる)。
   カメラの1枚の行ごと(または列ごと)の明るさを周波数解析し、ローリングシャッターの縞からチラつきを見つける */
(function (root) {
  'use strict';

  var SETTINGS = {
    AVERAGE_WEIGHT: 0.25, // 前のフレームまでの平均に、今のフレームを混ぜる割合(小さいほど安定)
    DEFAULT_READOUT_MS: 25, // カメラが画面の端から端まで読む時間の初期値(端末で違うので校正で直す)
    SNR_DETECT: 8, // ピークが雑音(中央値)の何倍あれば検出とみなすか
    DEPTH_DETECT: 0.01, // 明暗差 1% 以上で検出
    DEPTH_STRONG: 0.05, // 明暗差 5% 以上で強いチラつき
    HARMONIC_RATIO: 0.2, // 倍音の元の周波数を採るのは、ピークの強さのこの割合以上ある時
    SPREAD_RATIO: 0.15, // 区間ごとの揺れの、いちばん小さい区間と大きい区間の比の下限
    MIN_MEAN: 12, // これより暗い(0〜255)と判定しない
    MAX_MEAN: 245, // これより明るいと白飛びとみなす
    READOUT_MIN_MS: 1,
    READOUT_MAX_MS: 200,
  };

  var trigByLength = {};
  function trigOf(length) {
    var t = trigByLength[length];
    if (!t) {
      var cos = new Float64Array(length),
        sin = new Float64Array(length);
      for (var i = 0; i < length; i++) {
        cos[i] = Math.cos((2 * Math.PI * i) / length);
        sin[i] = Math.sin((2 * Math.PI * i) / length);
      }
      t = trigByLength[length] = { cos: cos, sin: sin };
    }
    return t;
  }

  /* 明るさの並び signal(行か列ごとの平均)を解析する。previousPower は前のフレームまでの平均(無ければ null)。
     縞の本数(画面の端から端までの周期の数)・強さ(雑音の何倍か)・明暗差(平均に対する振れ幅)を返す */
  function analyzeSignal(signal, previousPower) {
    var n = signal.length,
      i,
      k;
    var mean = 0;
    for (i = 0; i < n; i++) mean += signal[i];
    mean /= n;

    /* 照明のムラ(なだらかな傾き)を取り除き、端の影響を減らすハン窓をかける */
    var center = (n - 1) / 2,
      sumXY = 0,
      sumXX = 0;
    for (i = 0; i < n; i++) {
      sumXY += (i - center) * (signal[i] - mean);
      sumXX += (i - center) * (i - center);
    }
    var slope = sumXX > 0 ? sumXY / sumXX : 0;
    var detrended = new Float32Array(n),
      windowed = new Float64Array(n),
      windowSum = 0;
    for (i = 0; i < n; i++) {
      var w = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1));
      detrended[i] = signal[i] - mean - slope * (i - center);
      windowed[i] = detrended[i] * w;
      windowSum += w;
    }

    var kMin = 2,
      kMax = Math.max(kMin + 2, Math.floor(n / 3));
    var trig = trigOf(n),
      power = new Float64Array(kMax + 2);
    for (k = 1; k <= kMax + 1; k++) {
      var re = 0,
        im = 0;
      for (i = 0; i < n; i++) {
        var index = (k * i) % n;
        re += windowed[i] * trig.cos[index];
        im -= windowed[i] * trig.sin[index];
      }
      power[k] = re * re + im * im;
    }
    var averaged = power;
    if (previousPower && previousPower.length === power.length) {
      averaged = previousPower;
      for (k = 0; k < power.length; k++)
        averaged[k] =
          averaged[k] * (1 - SETTINGS.AVERAGE_WEIGHT) + power[k] * SETTINGS.AVERAGE_WEIGHT;
    }

    var band = Array.prototype.slice.call(averaged.subarray(kMin, kMax + 1)).sort(function (a, b) {
      return a - b;
    });
    var noise = Math.max(band[Math.floor(band.length / 2)] || 0, 1e-12);

    var peak = kMin;
    for (k = kMin + 1; k <= kMax; k++) if (averaged[k] > averaged[peak]) peak = k;
    peak = fundamentalOf(averaged, peak, kMin, kMax, noise);

    /* 放物線で、ピークの位置と高さを区切りの間まで細かく求める */
    var a0 = Math.sqrt(averaged[peak - 1]),
      a1 = Math.sqrt(averaged[peak]),
      a2 = Math.sqrt(averaged[peak + 1]);
    var curve = a0 - 2 * a1 + a2;
    var offset = curve !== 0 ? (0.5 * (a0 - a2)) / curve : 0;
    if (!isFinite(offset) || Math.abs(offset) > 0.5) offset = 0;
    var peakAmplitude = Math.max(a1, a1 - 0.25 * (a0 - a2) * offset);

    return {
      length: n,
      mean: mean,
      detrended: detrended,
      power: averaged,
      kMin: kMin,
      kMax: kMax,
      peakIndex: peak,
      cycles: peak + offset,
      noise: noise,
      snr: averaged[peak] / noise,
      isSpread: isSpread(detrended),
      depth: mean > 0 ? (2 * peakAmplitude) / windowSum / mean : 0,
      isDark: mean < SETTINGS.MIN_MEAN,
      isSaturated: mean > SETTINGS.MAX_MEAN,
    };
  }

  /* 縞は画面の端から端まで続くが、映っている物(明るい物が1つ など)の明るさのムラは一部にしか無い。
     4つに分けた区間ごとの揺れ(標準偏差)が、どの区間にもある程度あれば縞とみなす */
  function isSpread(values) {
    var parts = 4,
      size = Math.floor(values.length / parts),
      smallest = Infinity,
      largest = 0;
    for (var p = 0; p < parts; p++) {
      var sum = 0,
        sumSquares = 0;
      for (var i = p * size; i < (p + 1) * size; i++) {
        sum += values[i];
        sumSquares += values[i] * values[i];
      }
      var deviation = Math.sqrt(Math.max(0, sumSquares / size - (sum / size) * (sum / size)));
      smallest = Math.min(smallest, deviation);
      largest = Math.max(largest, deviation);
    }
    return largest > 0 && smallest / largest >= SETTINGS.SPREAD_RATIO;
  }

  /* いちばん強いのが2倍・3倍の倍音だった時は、元の周波数を返す(LED の矩形の明滅は倍音が強いことがある) */
  function fundamentalOf(power, peak, kMin, kMax, noise) {
    var divisors = [3, 2];
    for (var d = 0; d < divisors.length; d++) {
      var guess = Math.round(peak / divisors[d]);
      if (guess < kMin) continue;
      var best = guess;
      for (var k = Math.max(kMin, guess - 1); k <= Math.min(kMax, guess + 1); k++)
        if (power[k] > power[best]) best = k;
      if (
        power[best] > SETTINGS.HARMONIC_RATIO * power[peak] &&
        power[best] / noise >= SETTINGS.SNR_DETECT
      )
        return best;
    }
    return peak;
  }

  /* 判定: idle(まだ) / dark / saturated / none / weak / strong */
  function levelOf(result) {
    if (!result) return 'idle';
    if (result.isDark) return 'dark';
    if (result.isSaturated) return 'saturated';
    if (
      !result.isSpread ||
      result.snr < SETTINGS.SNR_DETECT ||
      result.depth < SETTINGS.DEPTH_DETECT
    )
      return 'none';
    return result.depth >= SETTINGS.DEPTH_STRONG ? 'strong' : 'weak';
  }

  function isDetected(level) {
    return level === 'weak' || level === 'strong';
  }

  /* 縞の本数を周波数(Hz)にする。カメラが端から端まで読むのに readoutMs かかるので、その間の明滅の回数が縞の本数 */
  function hertzOf(cycles, readoutMs) {
    return cycles / (readoutMs / 1000);
  }

  /* 決まった周波数(100 / 120Hz)の照明を映した時の縞の本数から、読み取り時間を求める。範囲外なら null */
  function readoutFromCalibration(cycles, targetHz) {
    var ms = (cycles / targetHz) * 1000;
    return ms >= SETTINGS.READOUT_MIN_MS && ms <= SETTINGS.READOUT_MAX_MS ? ms : null;
  }

  /* 周波数から考えられる原因: east(100Hz 付近) / west(120Hz 付近) / pwm(300Hz より上) / other */
  function sourceOf(hertz) {
    if (Math.abs(hertz - 100) / 100 < 0.12) return 'east';
    if (Math.abs(hertz - 120) / 120 < 0.12) return 'west';
    if (hertz > 300) return 'pwm';
    return 'other';
  }

  var api = {
    SETTINGS: SETTINGS,
    analyzeSignal: analyzeSignal,
    levelOf: levelOf,
    isDetected: isDetected,
    hertzOf: hertzOf,
    readoutFromCalibration: readoutFromCalibration,
    sourceOf: sourceOf,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.FlickerCore = api;
})(this);
