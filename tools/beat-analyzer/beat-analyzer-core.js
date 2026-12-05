/* ビート解析の計算(DOM を使わない)。画面・Worker・Node の試験から使う。
   拍の解析(スペクトル差分の立ち上がり → 自己相関のテンポ → 動的計画法の拍)、拍の添字と位相、局所テンポ、
   拍の刻みを倍・半分にする、波形の山、試しの音、WAV */
(function (root) {
  'use strict';

  var ANALYZER_VERSION = 3; // 解析の中身を変えたら上げる(前の結果を使わなくなる)
  var SAMPLE_RATE = 44100; // 読み込んだ音の標本化周波数
  var MIN_TEMPO = 40,
    MAX_TEMPO = 208;
  var RATE = 22050, // 解析は半分の標本化周波数で行う(拍に要る帯域は足り、計算は半分)
    WINDOW = 1024,
    HOP = 220, // 約 10 ミリ秒
    FPS = RATE / HOP,
    PRIOR_TEMPO = 120, // テンポの選び方の好み(この辺りを選びやすい)
    PRIOR_OCTAVES = 1,
    TIGHTNESS = 100, // 拍の間隔がテンポからずれるのをどれだけ嫌うか
    SLOW_TEMPO = 80, // これより遅く、拍の間にも強い音がある時は、刻みを倍にする
    FAST_TEMPO = 160, // これより速く、1つおきの拍が弱い時は、刻みを半分にする
    MIDDLE_RATIO = 0.6,
    ALTERNATE_RATIO = 0.5,
    MEDIAN_REACH = 10, // 打楽器の部分を分ける中央値の幅(前後 10 フレーム = 約 0.1 秒)
    DRUM_SHARE = 0.03, // 短く鳴る音がこの割合以上なら、ドラムがあるとみなす(合成の音で決めた目安)
    FLAT = 0.05; // 立ち上がりがこれより小さい時は、変化が無いとみなす(持続する正弦波で 0.02、小さなクリックで 0.2)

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

  /* キャッシュの鍵。解析器か設定が変われば、別の鍵になる */
  function cacheKeyOf(hash) {
    return [hash, 'own-' + ANALYZER_VERSION, MIN_TEMPO + '-' + MAX_TEMPO].join(':');
  }

  /* バイト数を、読みやすい単位(B・KB・MB・GB。1024 ごと)に */
  function bytesTextOf(bytes) {
    var units = ['B', 'KB', 'MB', 'GB', 'TB'],
      value = Math.max(0, bytes || 0),
      unit = 0;
    while (value >= 1024 && unit < units.length - 1) {
      value /= 1024;
      unit++;
    }
    return (
      (unit === 0 ? String(Math.round(value)) : value.toFixed(value < 10 ? 1 : 0)) +
      ' ' +
      units[unit]
    );
  }

  /* 秒を「分:秒.ミリ秒」に */
  function timeTextOf(seconds) {
    var minutes = Math.floor(seconds / 60),
      rest = seconds - minutes * 60;
    return minutes + ':' + (rest < 10 ? '0' : '') + rest.toFixed(3);
  }

  /* ---- 拍の解析 ---- */

  /* 44.1kHz を 22.05kHz に(隣と混ぜてから1つおきに取り、折り返しを少し抑える) */
  function halfOf(samples) {
    var out = new Float32Array(Math.floor(samples.length / 2));
    for (var i = 0; i < out.length; i++) {
      var j = 2 * i;
      out[i] =
        0.25 * (j > 0 ? samples[j - 1] : 0) + 0.5 * samples[j] + 0.25 * (samples[j + 1] || 0);
    }
    return out;
  }

  /* 基数 2 の FFT(re・im をその場で書き換える)。回転の値は表から引く */
  function transformerOf(size) {
    var cos = new Float64Array(size / 2),
      sin = new Float64Array(size / 2);
    for (var k = 0; k < size / 2; k++) {
      cos[k] = Math.cos((2 * Math.PI * k) / size);
      sin[k] = -Math.sin((2 * Math.PI * k) / size);
    }
    return function (re, im) {
      for (var i = 1, j = 0; i < size; i++) {
        var bit = size >> 1;
        for (; j & bit; bit >>= 1) j ^= bit;
        j ^= bit;
        if (i < j) {
          var t = re[i];
          re[i] = re[j];
          re[j] = t;
          t = im[i];
          im[i] = im[j];
          im[j] = t;
        }
      }
      for (var length = 2; length <= size; length <<= 1) {
        var half = length >> 1,
          stride = size / length;
        for (var start = 0; start < size; start += length)
          for (var m = 0; m < half; m++) {
            var a = start + m,
              b = a + half,
              wr = cos[m * stride],
              wi = sin[m * stride],
              tr = wr * re[b] - wi * im[b],
              ti = wr * im[b] + wi * re[b];
            re[b] = re[a] - tr;
            im[b] = im[a] - ti;
            re[a] += tr;
            im[a] += ti;
          }
      }
    };
  }

  /* 帯域の区切り(30Hz〜8kHz を 1 オクターブに 3 つ)。低い音(バスドラム)と高い音(スネア・ハイハット)が
     同じくらいに効くよう、帯域ごとに差分を取る */
  function bandEdgesOf() {
    var edges = [],
      last = 0;
    for (var f = 30; f < 8000; f *= Math.pow(2, 1 / 3)) {
      var bin = Math.max(1, Math.round((f / RATE) * WINDOW));
      if (bin > last) edges.push((last = bin));
    }
    edges.push(Math.round((8000 / RATE) * WINDOW));
    return edges;
  }

  /* 増えた分だけの和(スペクトル差分)から、ゆっくりした変化(前後 0.5 秒の平均)を引き、二乗平均の平方根で割る */
  function normalizedOf(flux) {
    var frames = flux.length,
      reach = Math.round(FPS / 2),
      prefix = new Float64Array(frames + 1),
      values = new Float32Array(frames),
      square = 0;
    for (var f = 0; f < frames; f++) prefix[f + 1] = prefix[f] + flux[f];
    for (f = 0; f < frames; f++) {
      var low = Math.max(0, f - reach),
        high = Math.min(frames, f + reach + 1),
        v = flux[f] - (prefix[high] - prefix[low]) / (high - low);
      values[f] = v > 0 ? v : 0;
      square += values[f] * values[f];
    }
    var deviation = frames ? Math.sqrt(square / frames) : 0;
    for (f = 0; f < frames; f++) values[f] = deviation > FLAT ? values[f] / deviation : 0;
    return values;
  }

  /* 帯域ごとの振幅の並び(levels[f * bands + band])から、対数で縮めた振幅の増えた分の和 */
  function fluxOf(levels, frames, bands) {
    var flux = new Float32Array(frames),
      scale = 1000 / (WINDOW / 4); // 振幅 1 の正弦波が 1000 になる
    for (var f = 1; f < frames; f++) {
      var sum = 0;
      for (var band = 0; band < bands; band++) {
        var now = Math.log(1 + scale * levels[f * bands + band]),
          before = Math.log(1 + scale * levels[(f - 1) * bands + band]);
        if (now > before) sum += now - before;
      }
      flux[f] = sum;
    }
    return flux;
  }

  /* 打楽器の部分(Fitzgerald 2010 の考え方を時間の方向だけに使う): 帯域ごとに、前後 0.1 秒の中央値より
     出っ張った分。続く音(声・弦・和音)は中央値に近く、短く鳴る音(ドラム)だけが残る */
  function percussiveOf(levels, frames, bands) {
    var out = new Float32Array(levels.length),
      window = [];
    for (var band = 0; band < bands; band++)
      for (var f = 0; f < frames; f++) {
        window.length = 0;
        for (
          var g = Math.max(0, f - MEDIAN_REACH);
          g <= Math.min(frames - 1, f + MEDIAN_REACH);
          g++
        )
          window.push(levels[g * bands + band]);
        window.sort(function (x, y) {
          return x - y;
        });
        var rest = levels[f * bands + band] - window[window.length >> 1];
        out[f * bands + band] = rest > 0 ? rest : 0;
      }
    return out;
  }

  /* 立ち上がりの強さ(フレームごと)。30Hz〜8kHz を 1 オクターブに 3 つの帯域に分け、帯域ごとの振幅から求める。
     ドラムがある時(短く鳴る音の割合が DRUM_SHARE 以上)は、打楽器の部分だけの立ち上がりを使い、
     ドラムの拍を優先する。拍の時刻を小数まで求めるのは、山の形がなめらかな全体の立ち上がり(timing)で行う。
     { values, timing, drums, share } */
  function onsetEnvelopeOf(samples) {
    var x = halfOf(samples),
      frames = x.length >= WINDOW ? Math.floor((x.length - WINDOW) / HOP) + 1 : 0,
      edges = bandEdgesOf(),
      bands = edges.length - 1,
      transform = transformerOf(WINDOW),
      hann = new Float32Array(WINDOW),
      re = new Float64Array(WINDOW),
      im = new Float64Array(WINDOW),
      levels = new Float32Array(frames * bands);
    for (var i = 0; i < WINDOW; i++) hann[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / WINDOW);
    for (var f = 0; f < frames; f++) {
      var offset = f * HOP;
      for (i = 0; i < WINDOW; i++) {
        re[i] = x[offset + i] * hann[i];
        im[i] = 0;
      }
      transform(re, im);
      for (var band = 0; band < bands; band++) {
        var energy = 0;
        for (var b = edges[band]; b < edges[band + 1]; b++) energy += re[b] * re[b] + im[b] * im[b];
        levels[f * bands + band] = Math.sqrt(energy / (edges[band + 1] - edges[band]));
      }
    }
    var percussive = percussiveOf(levels, frames, bands),
      total = 0,
      short = 0;
    for (i = 0; i < levels.length; i++) {
      total += levels[i];
      short += percussive[i];
    }
    var share = total > 0 ? short / total : 0,
      drums = share >= DRUM_SHARE;
    var whole = normalizedOf(fluxOf(levels, frames, bands));
    return {
      values: drums ? normalizedOf(fluxOf(percussive, frames, bands)) : whole,
      timing: whole,
      drums: drums,
      share: share,
    };
  }

  /* フレームの番号を秒に。差分は音が窓に入り始めたフレームで強く出るので、窓の頭から 0.7 の位置を拍の時刻とする
     (クリックと合成のドラムで、ずれが 2 ミリ秒ほどになる位置) */
  var FRAME_OFFSET = WINDOW * 0.7;
  function timeOfFrame(f) {
    return (f * HOP + FRAME_OFFSET) / RATE;
  }

  /* 立ち上がりの自己相関で、拍の周期(フレーム)を選ぶ。120 BPM 付近を選びやすくする重みを掛け、
     倍の速さにも同じくらいの周期がある時は、速い方を拍とする */
  function tempoOf(envelope) {
    var n = envelope.length,
      shortest = Math.floor((FPS * 60) / MAX_TEMPO),
      longest = Math.ceil((FPS * 60) / MIN_TEMPO);
    if (n <= longest * 2) return null;
    var correlation = new Float64Array(longest + 2);
    for (var lag = 0; lag <= longest + 1; lag++) {
      var sum = 0;
      for (var t = lag; t < n; t++) sum += envelope[t] * envelope[t - lag];
      correlation[lag] = sum / (n - lag);
    }
    var best = -1,
      bestScore = 0;
    for (lag = shortest; lag <= longest; lag++) {
      var octaves = Math.log2((FPS * 60) / lag / PRIOR_TEMPO) / PRIOR_OCTAVES,
        score = correlation[lag] * Math.exp(-0.5 * octaves * octaves);
      if (score > bestScore) {
        bestScore = score;
        best = lag;
      }
    }
    if (best < 0 || !(correlation[0] > 0)) return null;
    var halfLag = Math.round(best / 2);
    for (var d = -1; d <= 1; d++) {
      var candidate = halfLag + d;
      if (candidate >= shortest && correlation[candidate] >= 0.8 * correlation[best]) {
        best = candidate;
        break;
      }
    }
    /* 前後の値に放物線を当てて、周期を小数まで求める */
    var a = correlation[best - 1],
      b = correlation[best],
      c = correlation[best + 1],
      bend = a - 2 * b + c,
      period = best + (bend < 0 ? (0.5 * (a - c)) / bend : 0);
    return { period: period, bpm: (FPS * 60) / period, strength: b / correlation[0] };
  }

  /* 拍のフレーム(動的計画法。Ellis 2007 の考え方)。各フレームの点 = 立ち上がり + 前の拍までの点 −
     間隔が周期からずれた罰。最後の拍を選び、たどって戻る。最初と最後の弱い拍は落とす */
  function beatFramesOf(envelope, period) {
    var n = envelope.length,
      nearest = Math.max(1, Math.round(period / 2)),
      farthest = Math.round(period * 2),
      penalty = new Float64Array(farthest + 1),
      score = new Float64Array(n),
      back = new Int32Array(n);
    for (var d = nearest; d <= farthest; d++) {
      var r = Math.log(d / period);
      penalty[d] = TIGHTNESS * r * r;
    }
    for (var t = 0; t < n; t++) {
      var best = 0,
        from = -1;
      for (d = nearest; d <= farthest && d <= t; d++) {
        var v = score[t - d] - penalty[d];
        if (v > best) {
          best = v;
          from = t - d;
        }
      }
      score[t] = envelope[t] + best;
      back[t] = from;
    }
    /* 最後の拍: 点の山のうち、山の中央値の半分を超える最後の物 */
    var peaks = [];
    for (t = 1; t < n - 1; t++)
      if (score[t] > score[t - 1] && score[t] >= score[t + 1]) peaks.push(t);
    if (!peaks.length) return [];
    var values = peaks
        .map(function (p) {
          return score[p];
        })
        .sort(function (x, y) {
          return x - y;
        }),
      threshold = 0.5 * values[values.length >> 1],
      last = peaks[peaks.length - 1];
    for (var i = peaks.length - 1; i >= 0; i--)
      if (score[peaks[i]] > threshold) {
        last = peaks[i];
        break;
      }
    var frames = [];
    for (t = last; t >= 0; t = back[t]) frames.unshift(t);
    /* 最初と最後の、立ち上がりの弱い拍を落とす(曲の前後の無音で、周期だけで置いた拍) */
    var square = 0;
    frames.forEach(function (f) {
      square += envelope[f] * envelope[f];
    });
    var weak = 0.5 * Math.sqrt(square / frames.length);
    while (frames.length && envelope[frames[0]] < weak) frames.shift();
    while (frames.length && envelope[frames[frames.length - 1]] < weak) frames.pop();
    return frames;
  }

  /* フレーム f の前後 1 つを含めた立ち上がりの強さ(拍の時刻のわずかなずれを許す) */
  function strengthAt(envelope, f) {
    var value = 0;
    for (var d = -1; d <= 1; d++)
      if (f + d >= 0 && f + d < envelope.length) value = Math.max(value, envelope[f + d]);
    return value;
  }

  function meanOf(values) {
    var sum = 0;
    values.forEach(function (v) {
      sum += v;
    });
    return values.length ? sum / values.length : 0;
  }

  /* 拍の刻みの見直し。人が拍と感じやすいのは 80〜160 BPM 辺りなので、その外に出た時だけ、音の裏付けがあれば
     刻みを変えた周期を返す(変えない時は null)。
     遅すぎる: 拍と拍の真ん中にも、拍の 0.6 倍以上の強い音がある → 倍の速さ。
     速すぎる: 1つおきの拍の片方が、もう片方の 0.5 倍以下 → 半分の速さ */
  function revisedPeriodOf(envelope, frames, period) {
    if (frames.length < 8) return null;
    var bpm = (FPS * 60) / period,
      strength = function (f) {
        return strengthAt(envelope, f);
      },
      onBeats = meanOf(frames.map(strength));
    if (bpm < SLOW_TEMPO && bpm * 2 <= MAX_TEMPO) {
      var middles = frames.slice(1).map(function (f, i) {
        return strength(Math.round((f + frames[i]) / 2));
      });
      if (meanOf(middles) >= MIDDLE_RATIO * onBeats) return period / 2;
    }
    if (bpm > FAST_TEMPO && bpm / 2 >= MIN_TEMPO) {
      var phaseOf = function (phase) {
          return meanOf(
            frames
              .filter(function (f, i) {
                return i % 2 === phase;
              })
              .map(strength),
          );
        },
        even = phaseOf(0),
        odd = phaseOf(1);
      if (Math.min(even, odd) <= ALTERNATE_RATIO * Math.max(even, odd)) return period * 2;
    }
    return null;
  }

  /* 拍のフレームを小数まで: 前後 1 つの中の立ち上がりの山に放物線を当てる(約 10 ミリ秒の刻みをならす) */
  function refinedFrameOf(envelope, f) {
    var peak = f;
    for (var d = -1; d <= 1; d++)
      if (f + d > 0 && f + d < envelope.length - 1 && envelope[f + d] > envelope[peak])
        peak = f + d;
    if (peak <= 0 || peak >= envelope.length - 1) return f;
    var a = envelope[peak - 1],
      b = envelope[peak],
      c = envelope[peak + 1],
      bend = a - 2 * b + c;
    return bend < 0 ? peak + (0.5 * (a - c)) / bend : peak;
  }

  /* 拍の時刻から BPM(最初から最後の拍までの平均の間隔。フレームの刻みより細かく出る) */
  function bpmOf(beats) {
    var count = beats.length;
    return count > 1 ? (60 * (count - 1)) / (beats[count - 1] - beats[0]) : 0;
  }

  /* 44.1kHz・モノラルの信号の拍。strengths は拍ごとの立ち上がりの強さ(刻みを半分にする時、残す側を選ぶため) */
  function rhythmOf(samples) {
    var onset = onsetEnvelopeOf(samples),
      envelope = onset.values,
      tempo = tempoOf(envelope);
    if (!tempo) return { bpm: 0, beats: [], strengths: [], drums: onset.drums };
    var frames = beatFramesOf(envelope, tempo.period),
      revised = revisedPeriodOf(envelope, frames, tempo.period);
    if (revised) frames = beatFramesOf(envelope, revised);
    var beats = frames.map(function (f) {
      return timeOfFrame(refinedFrameOf(onset.timing, f));
    });
    return {
      bpm: bpmOf(beats) || tempo.bpm,
      drums: onset.drums,
      beats: beats,
      strengths: frames.map(function (f) {
        return Math.round(strengthAt(envelope, f) * 1000) / 1000;
      }),
    };
  }

  /* 刻みを変えた拍。level 1 は倍(拍と拍の真ん中を足す)、-1 は半分(立ち上がりの強い側の1つおきを残す)、0 はそのまま */
  function beatsAtLevel(beats, strengths, level) {
    if (level > 0) {
      var doubled = [];
      beats.forEach(function (t, i) {
        doubled.push(t);
        if (i < beats.length - 1) doubled.push((t + beats[i + 1]) / 2);
      });
      return doubled;
    }
    if (level < 0) {
      var sums = [0, 0];
      (strengths || []).forEach(function (v, i) {
        sums[i % 2] += v;
      });
      var counts = [Math.ceil(beats.length / 2), Math.floor(beats.length / 2)],
        phase = sums[1] / (counts[1] || 1) > sums[0] / (counts[0] || 1) ? 1 : 0;
      return beats.filter(function (t, i) {
        return i % 2 === phase;
      });
    }
    return beats.slice();
  }

  var api = {
    ANALYZER_VERSION: ANALYZER_VERSION,
    FPS: FPS,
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
    cacheKeyOf: cacheKeyOf,
    timeTextOf: timeTextOf,
    bytesTextOf: bytesTextOf,
    onsetEnvelopeOf: onsetEnvelopeOf,
    tempoOf: tempoOf,
    beatFramesOf: beatFramesOf,
    revisedPeriodOf: revisedPeriodOf,
    rhythmOf: rhythmOf,
    bpmOf: bpmOf,
    beatsAtLevel: beatsAtLevel,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.BeatCore = api;
})(typeof self !== 'undefined' ? self : this);
