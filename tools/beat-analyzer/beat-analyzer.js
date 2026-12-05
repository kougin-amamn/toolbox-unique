/* ビート解析の画面の動き。音源を 44.1kHz・モノラルにして Worker(だめなら画面の側)で拍を解析し、
   IndexedDB に結果を覚え、再生に合わせて拍の光・波形・テンポの変化・拍の一覧を出す。
   計算は BeatCore(beat-analyzer-core.js)。共通の log・ToolKit・I18n を使う */
(function () {
  'use strict';
  var $ = function (id) {
    return document.getElementById(id);
  };
  var C = window.BeatCore;
  var MIN_SECONDS = 5,
    MAX_SECONDS = 600,
    MAX_BYTES = 300 * 1024 * 1024,
    SILENT_RMS = 0.001,
    PEAK_STEP = 0.005, // 波形の山は 5 ミリ秒ごと
    ZOOM_SECONDS = 6;

  var run = 0,
    worker = null,
    busyOnMain = false,
    current = null,
    lastFile = null,
    audioUrl = null,
    shownIndex = -2,
    playing = false,
    workStarted = 0,
    workTimer = 0,
    workText = '',
    overviewImage = null,
    tempoImage = null;

  function say(text, vars) {
    return window.I18n ? I18n.say(text, vars) : log.format(text, vars);
  }

  function show(screen) {
    $('startScreen').hidden = screen !== 'start';
    $('workScreen').hidden = screen !== 'work';
    $('resultScreen').hidden = screen !== 'result';
  }

  /* 解析中の表示。段階の文と経過の秒 */
  function setWork(text) {
    workText = text;
    $('workStatus').textContent = say('{段階}({秒} 秒)', {
      段階: say(text),
      秒: ((performance.now() - workStarted) / 1000).toFixed(1),
    });
  }

  function stopWork() {
    clearInterval(workTimer);
    workTimer = 0;
  }

  function fail(text, vars) {
    stopWork();
    show('start');
    $('startStatus').textContent = say(text, vars);
  }

  /* ---- 結果の覚え(IndexedDB)。使えない時は覚えずに進む ---- */

  function openDatabase() {
    return new Promise(function (resolve, reject) {
      var request = indexedDB.open('beat-analyzer', 1);
      request.onupgradeneeded = function () {
        request.result.createObjectStore('results', { keyPath: 'key' });
      };
      request.onsuccess = function () {
        resolve(request.result);
      };
      request.onerror = function () {
        reject(request.error);
      };
    });
  }

  function storeOf(mode, use) {
    return openDatabase().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx = db.transaction('results', mode),
          request = use(tx.objectStore('results'));
        tx.oncomplete = function () {
          db.close();
          resolve(request.result);
        };
        tx.onerror = tx.onabort = function () {
          db.close();
          reject(tx.error);
        };
      });
    });
  }

  function savedResultOf(key) {
    return storeOf('readonly', function (store) {
      return store.get(key);
    }).catch(function (e) {
      log.warn('前の結果を読めませんでした', e);
      return null;
    });
  }

  function saveResult(record) {
    return storeOf('readwrite', function (store) {
      return store.put(record);
    })
      .then(showStorage)
      .catch(function (e) {
        log.warn('結果を覚えておけませんでした', e);
      });
  }

  /* 保存の使い方: この道具の結果の件数と大きさ(JSON にした長さからの目安)と、ブラウザの見積もり
     (navigator.storage.estimate。このサイト全体の使用量と上限の目安) */
  function resultsSizeOf() {
    var count = 0,
      bytes = 0;
    return storeOf('readonly', function (store) {
      var request = store.openCursor();
      request.onsuccess = function () {
        var cursor = request.result;
        if (!cursor) return;
        count++;
        bytes += JSON.stringify(cursor.value).length;
        cursor.continue();
      };
      return request;
    }).then(function () {
      return { count: count, bytes: bytes };
    });
  }

  function showStorage() {
    var results = resultsSizeOf().catch(function (e) {
        log.warn('保存した結果の大きさを調べられませんでした', e);
        return null;
      }),
      estimate =
        navigator.storage && navigator.storage.estimate
          ? navigator.storage.estimate().catch(function (e) {
              log.warn('保存の使用量を調べられませんでした', e);
              return null;
            })
          : Promise.resolve(null);
    return Promise.all([results, estimate]).then(function (found) {
      var mine = found[0],
        site = found[1];
      $('storageResults').textContent = mine
        ? say('{件数} 件・約 {大きさ}', { 件数: mine.count, 大きさ: C.bytesTextOf(mine.bytes) })
        : say('調べられません');
      $('storageUsage').textContent =
        site && site.usage !== undefined ? C.bytesTextOf(site.usage) : say('調べられません');
      $('storageQuota').textContent =
        site && site.quota !== undefined ? C.bytesTextOf(site.quota) : say('調べられません');
      $('storageBar').value = site && site.quota ? Math.min(1, site.usage / site.quota) : 0;
    });
  }

  /* ---- 読み込み ---- */

  function hashOf(buffer) {
    return crypto.subtle.digest('SHA-256', buffer).then(function (digest) {
      return Array.prototype.map
        .call(new Uint8Array(digest), function (b) {
          return (b < 16 ? '0' : '') + b.toString(16);
        })
        .join('');
    });
  }

  /* 44.1kHz の OfflineAudioContext でデコードすると、標本化周波数が直る。チャンネルは平均してモノラルに */
  function monoOf(buffer) {
    var context = new OfflineAudioContext(1, 1, C.SAMPLE_RATE);
    return context.decodeAudioData(buffer).then(function (audio) {
      var mono = new Float32Array(audio.length);
      for (var c = 0; c < audio.numberOfChannels; c++) {
        var data = audio.getChannelData(c);
        for (var i = 0; i < mono.length; i++) mono[i] += data[i] / audio.numberOfChannels;
      }
      return { samples: mono, channels: audio.numberOfChannels, duration: audio.duration };
    });
  }

  function start(file, force) {
    var my = ++run;
    lastFile = file;
    workStarted = performance.now();
    stopWork();
    workTimer = setInterval(function () {
      setWork(workText);
    }, 200);
    show('work');
    $('cancelBtn').hidden = false;
    $('startStatus').textContent = '';
    setWork('読み込んでいます…');
    if (file.size > MAX_BYTES) return fail('ファイルが大きすぎます(300MB まで)。');

    var loaded = null,
      key = null;
    file
      .arrayBuffer()
      .then(function (buffer) {
        return hashOf(buffer).then(function (hash) {
          key = C.cacheKeyOf(hash);
          return monoOf(buffer).catch(function (e) {
            throw {
              expected: '音源を読めませんでした。壊れているか、このブラウザで扱えない形式です。',
              error: e,
            };
          });
        });
      })
      .then(function (audio) {
        if (my !== run) return;
        if (audio.duration < MIN_SECONDS)
          throw {
            expected: '短すぎます({最短} 秒以上の音源を選んでください)。',
            vars: { 最短: MIN_SECONDS },
          };
        if (audio.duration > MAX_SECONDS)
          throw {
            expected: '長すぎます({最長} 分までの音源を選んでください)。',
            vars: { 最長: MAX_SECONDS / 60 },
          };
        if (C.rmsOf(audio.samples) < SILENT_RMS)
          throw { expected: 'ほぼ無音のため、拍を見つけられません。' };
        loaded = audio;
        loaded.peaks = C.peaksOf(audio.samples, C.SAMPLE_RATE, PEAK_STEP);
        loaded.loadMs = Math.round(performance.now() - workStarted);
        log.info(
          '音源を読みました(長さ ' +
            audio.duration.toFixed(1) +
            '秒 / ' +
            audio.channels +
            'チャンネル)',
        );
        return force ? null : savedResultOf(key);
      })
      .then(function (saved) {
        if (my !== run || !loaded) return;
        if (saved) {
          log.info(
            '前に解析した結果を使いました(BPM ' +
              saved.bpm.toFixed(1) +
              ' / 拍 ' +
              saved.beats.length +
              ')',
          );
          return finish(my, file, loaded, saved, null);
        }
        return analyze(my, loaded.samples).then(function (result) {
          if (my !== run || !result) return;
          if (result.beats.length < 2) throw { expected: '拍を見つけられませんでした。' };
          var record = {
            key: key,
            bpm: result.bpm,
            beats: result.beats,
            strengths: result.strengths,
            drums: result.drums,
            level: 0,
            duration: loaded.duration,
            analyzer: 'own ' + C.ANALYZER_VERSION,
            savedAt: new Date().toISOString(),
          };
          log.info(
            '解析を終えました(BPM ' +
              result.bpm.toFixed(1) +
              ' / 拍 ' +
              result.beats.length +
              (result.drums ? ' / ドラム優先' : '') +
              ' / 読み込み ' +
              loaded.loadMs +
              'ms / 解析 ' +
              result.ms +
              'ms / ' +
              (result.where === 'worker' ? 'Worker' : '画面の側') +
              ')',
          );
          return saveResult(record).then(function () {
            finish(my, file, loaded, record, result);
          });
        });
      })
      .catch(function (e) {
        if (my !== run) return;
        if (e && e.expected) {
          log.warn('解析できませんでした(' + log.format(e.expected, e.vars) + ')', e.error);
          return fail(e.expected, e.vars);
        }
        log.error('解析でエラーが発生しました', e);
        fail('解析でエラーが発生しました。別の音源で試してください。');
      });
  }

  /* ---- 解析: Worker で。Worker が使えない時は画面の側で ---- */

  function analyze(my, samples) {
    setWork('解析しています…');
    return analyzeInWorker(samples).catch(function (e) {
      if (my !== run || !e || !e.unavailable) throw e;
      log.warn('Worker を使えなかったので、画面の側で解析します', e.error);
      return analyzeOnMain(my, samples);
    });
  }

  function stopWorker() {
    if (worker) worker.terminate();
    worker = null;
  }

  function analyzeInWorker(samples) {
    return new Promise(function (resolve, reject) {
      var ready = false;
      stopWorker();
      try {
        worker = new Worker('./beat-analyzer-worker.js');
      } catch (e) {
        return reject({ unavailable: true, error: e });
      }
      var mine = worker;
      worker.onerror = function (e) {
        e.preventDefault();
        if (mine === worker) stopWorker();
        reject(ready ? new Error(e.message) : { unavailable: true, error: e.message });
      };
      worker.onmessage = function (event) {
        var message = event.data;
        if (message.type === 'ready') {
          ready = true;
          worker.postMessage({ samples: samples }, [samples.buffer]);
        } else if (message.type === 'result') {
          message.where = 'worker';
          stopWorker();
          resolve(message);
        } else if (message.type === 'error') {
          stopWorker();
          reject(new Error(message.message));
        }
      };
    });
  }

  function analyzeOnMain(my, samples) {
    $('cancelBtn').hidden = true; // 画面の側の解析は止められない
    setWork('解析しています…(終わるまで画面が止まることがあります)');
    return new Promise(function (resolve, reject) {
      setTimeout(function () {
        if (my !== run) return resolve(null);
        var at = performance.now();
        busyOnMain = true;
        try {
          var result = C.rhythmOf(samples);
          result.ms = Math.round(performance.now() - at);
          result.where = 'main';
          resolve(result);
        } catch (e) {
          reject(e);
        } finally {
          busyOnMain = false;
        }
      }, 60); // 文を描いてから止まる
    });
  }

  /* ---- 結果の表示 ---- */

  function finish(my, file, loaded, record, result) {
    if (my !== run) return;
    stopWork();
    current = { record: record, duration: loaded.duration, peaks: loaded.peaks };
    if (audioUrl) URL.revokeObjectURL(audioUrl);
    audioUrl = URL.createObjectURL(file);
    $('player').src = audioUrl;
    $('durationText').textContent = C.timeTextOf(loaded.duration).replace(/\.\d+$/, '');
    $('cachedText').hidden = !!result;
    $('drumsText').hidden = !record.drums;
    $('timingsText').textContent = result
      ? say('読み込み {読み込み}ms / 解析 {解析}ms({場所})', {
          読み込み: loaded.loadMs,
          解析: result.ms,
          場所: say(result.where === 'worker' ? 'Worker' : '画面の側'),
        })
      : say('読み込み {読み込み}ms / 前の結果を使いました', { 読み込み: loaded.loadMs });
    show('result');
    applyLevel();
  }

  /* 刻み(そのまま・倍・半分)に合わせて、拍・BPM・一覧・絵を作り直す */
  function applyLevel() {
    var record = current.record,
      level = record.level || 0;
    current.beats = C.beatsAtLevel(record.beats, record.strengths, level);
    current.tempos = C.localTemposOf(current.beats);
    current.bpm = C.bpmOf(current.beats) || record.bpm;
    $('bpmText').textContent = current.bpm.toFixed(1) + ' BPM';
    $('countText').textContent = String(current.beats.length);
    $('levelText').textContent = say(
      level > 0 ? '解析した刻みの倍' : level < 0 ? '解析した刻みの半分' : '解析した刻み',
    );
    $('doubleBtn').disabled = level > 0;
    $('halveBtn').disabled = level < 0 || current.beats.length < 4;
    var known = current.tempos.filter(function (t) {
      return t !== null;
    });
    $('tempoText').textContent = known.length
      ? say('拍の間隔からのテンポ: 最小 {最小} / 最大 {最大} BPM(点線は全体)', {
          最小: Math.min.apply(null, known).toFixed(1),
          最大: Math.max.apply(null, known).toFixed(1),
        })
      : '';
    buildRows();
    overviewImage = tempoImage = null;
    shownIndex = -2;
    draw();
  }

  /* 刻みを変え、この音源の結果として覚えておく */
  function changeLevel(step) {
    var record = current.record;
    record.level = Math.max(-1, Math.min(1, (record.level || 0) + step));
    applyLevel();
    log.info(
      '拍の刻みを変えました(BPM ' + current.bpm.toFixed(1) + ' / 拍 ' + current.beats.length + ')',
    );
    saveResult(record);
  }

  function buildRows() {
    var rows = document.createDocumentFragment();
    current.beats.forEach(function (t, i) {
      var tr = document.createElement('tr'),
        span = i > 0 ? t - current.beats[i - 1] : null;
      [
        String(i + 1),
        C.timeTextOf(t),
        span === null ? '—' : span.toFixed(3),
        current.tempos[i] === null ? '—' : current.tempos[i].toFixed(1),
      ].forEach(function (text) {
        var td = document.createElement('td');
        td.textContent = text;
        tr.appendChild(td);
      });
      rows.appendChild(tr);
    });
    $('beatRows').replaceChildren(rows);
  }

  /* ---- 描画 ---- */

  function colorOf(name) {
    return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || '#888';
  }

  /* canvas の大きさを見た目に合わせる。変わった時は true */
  function fit(canvas) {
    var ratio = window.devicePixelRatio || 1,
      width = Math.round(canvas.clientWidth * ratio),
      height = Math.round(canvas.clientHeight * ratio);
    if (canvas.width === width && canvas.height === height) return false;
    canvas.width = width;
    canvas.height = height;
    return true;
  }

  /* 時刻 from〜to の波形を、横 1 画素ごとの最小と最大で描く */
  function drawWave(ctx, width, height, from, to) {
    var peaks = current.peaks,
      perPixel = (to - from) / width;
    ctx.fillStyle = colorOf('--outline');
    for (var x = 0; x < width; x++) {
      var a = Math.floor((from + x * perPixel) / peaks.step),
        b = Math.max(a + 1, Math.floor((from + (x + 1) * perPixel) / peaks.step)),
        low = 0,
        high = 0;
      for (var i = Math.max(0, a); i < Math.min(peaks.max.length, b); i++) {
        if (peaks.min[i] < low) low = peaks.min[i];
        if (peaks.max[i] > high) high = peaks.max[i];
      }
      var top = ((1 - high) / 2) * height,
        bottom = ((1 - low) / 2) * height;
      ctx.fillRect(x, top, 1, Math.max(1, bottom - top));
    }
  }

  function drawBeatLines(ctx, width, height, from, to, alpha) {
    var first = Math.max(0, C.beatIndexOf(current.beats, from));
    ctx.fillStyle = colorOf('--primary');
    ctx.globalAlpha = alpha;
    var ratio = window.devicePixelRatio || 1;
    for (var i = first; i < current.beats.length && current.beats[i] <= to; i++) {
      if (current.beats[i] < from) continue;
      ctx.fillRect(((current.beats[i] - from) / (to - from)) * width, 0, ratio, height);
    }
    ctx.globalAlpha = 1;
  }

  function drawPlayhead(ctx, x, height) {
    ctx.fillStyle = colorOf('--tertiary');
    ctx.fillRect(x - 1, 0, 2 * (window.devicePixelRatio || 1), height);
  }

  /* 全体とテンポの絵は、大きさが変わった時だけ作り直し、毎回は写して再生の位置を足す */
  function cachedImage(canvas, image, paint) {
    if (fit(canvas) || !image) {
      var off = document.createElement('canvas');
      off.width = canvas.width;
      off.height = canvas.height;
      paint(off.getContext('2d'), off.width, off.height);
      image = off;
    }
    var ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(image, 0, 0);
    return image;
  }

  function paintTempo(ctx, width, height) {
    var known = current.tempos.filter(function (t) {
      return t !== null;
    });
    if (!known.length) return;
    var low = Math.min(Math.min.apply(null, known), current.bpm) - 5,
      high = Math.max(Math.max.apply(null, known), current.bpm) + 5,
      yOf = function (bpm) {
        return height - ((bpm - low) / (high - low)) * height;
      },
      ratio = window.devicePixelRatio || 1;
    ctx.strokeStyle = colorOf('--on-surface-variant');
    ctx.lineWidth = ratio;
    ctx.setLineDash([4 * ratio, 4 * ratio]);
    ctx.beginPath();
    ctx.moveTo(0, yOf(current.bpm));
    ctx.lineTo(width, yOf(current.bpm));
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.strokeStyle = colorOf('--primary');
    ctx.lineWidth = 1.5 * ratio;
    ctx.beginPath();
    var started = false;
    current.beats.forEach(function (t, i) {
      if (current.tempos[i] === null) return;
      var x = (t / current.duration) * width,
        y = yOf(current.tempos[i]);
      if (started) ctx.lineTo(x, y);
      else ctx.moveTo(x, y);
      started = true;
    });
    ctx.stroke();
  }

  function drawPulse(time, index) {
    var beats = current.beats,
      level = 0;
    if (index >= 0) {
      var span =
        index < beats.length - 1
          ? beats[index + 1] - beats[index]
          : index > 0
            ? beats[index] - beats[index - 1]
            : 0.5;
      level = Math.exp(-8 * Math.min(1, (time - beats[index]) / span));
    }
    var dot = $('pulseDot');
    dot.style.transform = 'scale(' + (1 + 0.45 * level).toFixed(3) + ')';
    dot.style.opacity = (0.35 + 0.65 * level).toFixed(3);
    if (index === shownIndex) return;
    var rows = $('beatRows').children;
    if (rows[shownIndex]) rows[shownIndex].classList.remove('now');
    if (rows[index]) rows[index].classList.add('now');
    shownIndex = index;
    $('beatText').textContent =
      index >= 0 ? say('{番号} 拍目', { 番号: index + 1 }) : say('再生すると拍が光ります');
  }

  function draw() {
    if (!current || $('resultScreen').hidden) return;
    var time = $('player').currentTime || 0,
      index = C.beatIndexOf(current.beats, time);
    drawPulse(time, index);

    var zoom = $('zoomCanvas');
    fit(zoom);
    var z = zoom.getContext('2d'),
      from = time - ZOOM_SECONDS / 2,
      to = time + ZOOM_SECONDS / 2;
    z.clearRect(0, 0, zoom.width, zoom.height);
    drawWave(z, zoom.width, zoom.height, from, to);
    drawBeatLines(z, zoom.width, zoom.height, from, to, 0.9);
    drawPlayhead(z, zoom.width / 2, zoom.height);

    var overview = $('overviewCanvas');
    overviewImage = cachedImage(overview, overviewImage, function (ctx, width, height) {
      drawWave(ctx, width, height, 0, current.duration);
      drawBeatLines(ctx, width, height, 0, current.duration, 0.35);
    });
    drawPlayhead(
      overview.getContext('2d'),
      (time / current.duration) * overview.width,
      overview.height,
    );

    var tempo = $('tempoCanvas');
    tempoImage = cachedImage(tempo, tempoImage, paintTempo);
    drawPlayhead(tempo.getContext('2d'), (time / current.duration) * tempo.width, tempo.height);
  }

  function loop() {
    draw();
    if (playing) requestAnimationFrame(loop);
  }

  /* ---- 操作 ---- */

  $('fileInput').addEventListener('change', function () {
    var file = this.files && this.files[0];
    this.value = '';
    if (file) start(file, false);
  });

  $('sampleBtn').addEventListener('click', function () {
    var click = C.clickTrackOf(120, 20, C.SAMPLE_RATE);
    start(
      new File([C.wavOf(click.samples, click.rate)], 'sample.wav', { type: 'audio/wav' }),
      false,
    );
  });

  $('cancelBtn').addEventListener('click', function () {
    if (busyOnMain) return;
    run++;
    stopWorker();
    stopWork();
    show('start');
    log.info('解析を取り消しました');
  });

  $('doubleBtn').addEventListener('click', function () {
    changeLevel(1);
  });
  $('halveBtn').addEventListener('click', function () {
    changeLevel(-1);
  });

  $('reanalyzeBtn').addEventListener('click', function () {
    $('player').pause();
    if (lastFile) start(lastFile, true);
  });

  $('otherBtn').addEventListener('click', function () {
    $('player').pause();
    current = null;
    show('start');
  });

  var player = $('player');
  player.addEventListener('play', function () {
    playing = true;
    loop();
  });
  ['pause', 'ended'].forEach(function (name) {
    player.addEventListener(name, function () {
      playing = false;
      draw();
    });
  });
  ['seeked', 'loadedmetadata'].forEach(function (name) {
    player.addEventListener(name, draw);
  });

  $('overviewCanvas').addEventListener('pointerdown', function (event) {
    if (!current) return;
    var box = this.getBoundingClientRect(),
      ratio = Math.min(1, Math.max(0, (event.clientX - box.left) / box.width));
    player.currentTime = ratio * current.duration;
  });

  $('storagePanel').addEventListener('toggle', function () {
    if (this.open) showStorage();
  });

  window.addEventListener('resize', draw);
  document.addEventListener('i18n-ready', function () {
    shownIndex = -2;
    draw();
  });
  new MutationObserver(function () {
    overviewImage = tempoImage = null; // テーマが変わると色が変わる
    draw();
  }).observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['class', 'data-theme', 'style'],
  });
})();
