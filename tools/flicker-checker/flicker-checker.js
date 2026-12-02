/* チラつきチェッカーの画面の動き。カメラの映像を縮めて行・列ごとの明るさを取り、FlickerCore で縞を調べる。
   共通の log・Env・ToolKit を使う */
(function () {
  'use strict';
  var $ = function (id) {
    return document.getElementById(id);
  };
  var C = window.FlickerCore;
  var ANALYSIS_SIDE = 480; // 解析用に縮める長辺のピクセル数(縞の細かさと重さの釣り合い)
  var SCREEN_INTERVAL_MS = 250; // 数字とグラフを書き直す間隔
  var READOUT_KEY = 'flicker-checker-readout';
  var DEFAULT_EXPOSURE = 10; // 1/1000 秒(exposureTime の単位は 100 マイクロ秒)
  var MAX_EXPOSURE = 333; // 1/30 秒まで

  var video = $('video'),
    stripeView = $('stripeView'),
    stripeContext = stripeView.getContext('2d'),
    work = document.createElement('canvas'),
    workContext = work.getContext('2d', { willReadFrequently: true });
  var cameraBtn = $('cameraBtn'),
    pauseBtn = $('pauseBtn'),
    resetBtn = $('resetBtn'),
    statusText = $('statusText'),
    verdict = $('verdict'),
    readoutInput = $('readoutInput'),
    exposureRange = $('exposureRange'),
    calibrateText = $('calibrateText');

  var stream = null,
    track = null,
    running = false,
    paused = false,
    sizeKey = '',
    powerByAxis = { row: null, column: null },
    current = null,
    currentAxis = 'row',
    maxDepth = 0,
    detectedOnce = false,
    lastScreenAt = 0,
    exposure = null,
    wakeLock = null,
    readoutMs = readoutOfStorage();

  readoutInput.value = readoutMs.toFixed(1);

  function say(text, vars) {
    return window.I18n ? I18n.say(text, vars) : log.format(text, vars);
  }

  function readoutOfStorage() {
    try {
      var saved = Number(localStorage.getItem(READOUT_KEY));
      if (saved >= C.SETTINGS.READOUT_MIN_MS && saved <= C.SETTINGS.READOUT_MAX_MS) return saved;
    } catch (e) {
      log.warn('読み取り時間を読み込めなかったので初期値にしました', e);
    }
    return C.SETTINGS.DEFAULT_READOUT_MS;
  }

  function saveReadout(ms) {
    readoutMs = ms;
    readoutInput.value = ms.toFixed(1);
    try {
      if (ms === C.SETTINGS.DEFAULT_READOUT_MS) localStorage.removeItem(READOUT_KEY);
      else localStorage.setItem(READOUT_KEY, String(ms));
    } catch (e) {
      log.warn('読み取り時間を保存できませんでした(このページだけ有効です)', e);
    }
  }

  function resetMeasurement() {
    powerByAxis = { row: null, column: null };
    current = null;
    maxDepth = 0;
    detectedOnce = false;
    $('maxDepthText').textContent = '—';
  }

  /* 測っている間は画面を消さない(対応していない端末では何もしない) */
  function lockScreen() {
    if (!navigator.wakeLock || wakeLock) return;
    navigator.wakeLock.request('screen').then(
      function (lock) {
        wakeLock = lock;
        lock.addEventListener('release', function () {
          wakeLock = null;
        });
      },
      function (e) {
        log.warn('画面を点けたままにできませんでした', e);
      },
    );
  }
  function unlockScreen() {
    if (wakeLock) wakeLock.release().catch(function () {});
    wakeLock = null;
  }

  /* ---- カメラ ---- */

  function start() {
    statusText.textContent = 'カメラを準備しています…';
    return ToolKit.media
      .open(
        {
          video: {
            facingMode: { ideal: 'environment' },
            width: { ideal: 1280 },
            height: { ideal: 720 },
            frameRate: { ideal: 30 },
          },
        },
        'カメラ',
      )
      .then(function (r) {
        if (!r.stream) {
          statusText.textContent = r.message;
          cameraBtn.textContent = 'カメラを許可';
          return;
        }
        stream = r.stream;
        track = stream.getVideoTracks()[0];
        video.srcObject = stream;
        return video.play().then(
          function () {
            begin();
          },
          function (e) {
            log.warn('映像の再生を開始できませんでした', e);
            begin();
          },
        );
      });
  }

  function begin() {
    running = true;
    paused = false;
    sizeKey = '';
    resetMeasurement();
    lockScreen();
    $('viewerEmpty').hidden = true;
    stripeView.hidden = false;
    cameraBtn.textContent = 'カメラをオフ';
    pauseBtn.disabled = resetBtn.disabled = false;
    pauseBtn.textContent = '一時停止';
    statusText.textContent = '計測中…';
    setUpExposure();
    log('カメラを開始しました(背面 / ' + ToolKit.media.size(track) + ')');
    scheduleFrame();
  }

  function stop() {
    var summary =
      maxDepth > 0
        ? '最大の明暗差 ' + (maxDepth * 100).toFixed(1) + '%'
        : 'チラつきは検出されませんでした';
    running = false;
    ToolKit.media.stop(stream);
    stream = track = null;
    video.srcObject = null;
    unlockScreen();
    $('viewerEmpty').hidden = false;
    stripeView.hidden = true;
    cameraBtn.textContent = 'カメラをオン';
    pauseBtn.disabled = resetBtn.disabled = true;
    $('exposureBox').hidden = true;
    $('exposureNote').hidden = false;
    statusText.textContent = '止めました。カメラは使っていません';
    log('カメラを停止しました(' + summary + ')');
  }

  /* シャッター速度は Android の Chrome など一部だけが変えられる。変えられない端末は自動の露出のまま測る */
  function setUpExposure() {
    var capabilities = track.getCapabilities ? track.getCapabilities() : {};
    var range = capabilities.exposureTime,
      modes = capabilities.exposureMode || [];
    if (!range || modes.indexOf('manual') < 0 || !(range.max > range.min)) {
      exposure = null;
      $('exposureBox').hidden = true;
      $('exposureNote').hidden = false;
      $('exposureNote').textContent =
        'この端末ではシャッター速度を変えられません。縞が見えにくい時は、照明に照らされた白い紙や壁に近づけてください。';
      log.warn('この端末ではシャッター速度を変えられません(自動の露出で測ります)');
      return;
    }
    exposure = {
      min: Math.max(range.min, 1e-3),
      max: Math.min(range.max, MAX_EXPOSURE),
      iso: capabilities.iso || null,
    };
    $('exposureBox').hidden = false;
    $('exposureNote').hidden = true;
    var initial = Math.min(Math.max(DEFAULT_EXPOSURE, exposure.min), exposure.max);
    exposureRange.value = String(Math.round(sliderOfExposure(initial)));
    applyExposure().then(function () {
      log('シャッター速度を変えられます(初期 ' + exposureLabelOf(initial) + ')');
    });
  }

  /* スライダーは対数の目盛り(速い側を細かく選べるように) */
  function exposureOfSlider(value) {
    var t = value / 1000;
    return Math.exp(Math.log(exposure.min) + t * (Math.log(exposure.max) - Math.log(exposure.min)));
  }
  function sliderOfExposure(units) {
    return (
      ((Math.log(units) - Math.log(exposure.min)) /
        (Math.log(exposure.max) - Math.log(exposure.min))) *
      1000
    );
  }
  function exposureLabelOf(units) {
    return '1/' + Math.round(1 / (units * 1e-4)) + ' 秒';
  }

  function applyExposure() {
    if (!track || !exposure) return Promise.resolve();
    var units = exposureOfSlider(Number(exposureRange.value));
    $('exposureText').textContent = exposureLabelOf(units);
    var manual = { exposureMode: 'manual', exposureTime: units };
    /* 速くすると暗くなるので、感度を上げられる端末では上げる */
    var withIso = exposure.iso && exposure.iso.max ? { iso: Math.min(exposure.iso.max, 1600) } : {};
    resetMeasurement();
    return track
      .applyConstraints({ advanced: [Object.assign({}, manual, withIso)] })
      .catch(function () {
        return track.applyConstraints({ advanced: [manual] });
      })
      .catch(function (e) {
        log.warn('シャッター速度を変えられませんでした', e);
      });
  }

  /* ---- フレームごとの解析 ---- */

  function scheduleFrame() {
    if (!running) return;
    if (video.requestVideoFrameCallback) video.requestVideoFrameCallback(onFrame);
    else requestAnimationFrame(onFrame);
  }

  function onFrame() {
    if (!running) return;
    if (!paused) analyzeFrame();
    scheduleFrame();
  }

  function analyzeFrame() {
    var vw = video.videoWidth,
      vh = video.videoHeight;
    if (!vw || !vh) return;
    var scale = Math.min(1, ANALYSIS_SIDE / Math.max(vw, vh));
    var w = Math.max(16, Math.round(vw * scale)),
      h = Math.max(16, Math.round(vh * scale));
    if (w + 'x' + h !== sizeKey) {
      sizeKey = w + 'x' + h;
      work.width = w;
      work.height = h;
      powerByAxis = { row: null, column: null };
    }
    workContext.drawImage(video, 0, 0, w, h);
    var data = workContext.getImageData(0, 0, w, h).data;

    /* 行の平均は中央 60% の列で、列の平均は中央 60% の行で取る(端の暗さを避ける) */
    var x0 = Math.floor(w * 0.2),
      x1 = Math.ceil(w * 0.8),
      y0 = Math.floor(h * 0.2),
      y1 = Math.ceil(h * 0.8);
    var rows = new Float32Array(h),
      columns = new Float32Array(w);
    for (var y = 0; y < h; y++) {
      var inMiddle = y >= y0 && y < y1,
        p = y * w * 4;
      for (var x = 0; x < w; x++, p += 4) {
        var luminance = 0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2];
        if (x >= x0 && x < x1) rows[y] += luminance;
        if (inMiddle) columns[x] += luminance;
      }
    }
    for (y = 0; y < h; y++) rows[y] /= x1 - x0;
    for (x = 0; x < w; x++) columns[x] /= y1 - y0;

    var row = C.analyzeSignal(rows, powerByAxis.row),
      column = C.analyzeSignal(columns, powerByAxis.column);
    powerByAxis.row = row.power;
    powerByAxis.column = column.power;

    /* スマホの持ち方で縞の向きが変わるので、縞が強く出ている方向を採る */
    var useColumn = strengthOf(column) > strengthOf(row);
    currentAxis = useColumn ? 'column' : 'row';
    current = useColumn ? column : row;
    drawStripes(current, currentAxis, w, h);

    var now = performance.now();
    if (now - lastScreenAt > SCREEN_INTERVAL_MS) {
      lastScreenAt = now;
      showResult();
    }
  }

  function strengthOf(result) {
    return result.snr >= C.SETTINGS.SNR_DETECT ? result.snr * result.depth : 0;
  }

  /* ---- 表示 ---- */

  function scaleOf(result) {
    var largest = Math.max(result.mean * 0.02, 1); // 雑音だけの時に縞が出たように見せない
    for (var i = 0; i < result.detrended.length; i++)
      largest = Math.max(largest, Math.abs(result.detrended[i]));
    return largest;
  }

  function drawStripes(result, axis, w, h) {
    var width = 64,
      height = Math.max(16, Math.round((width * h) / w));
    if (stripeView.width !== width || stripeView.height !== height) {
      stripeView.width = width;
      stripeView.height = height;
    }
    var values = result.detrended,
      scale = scaleOf(result),
      image = stripeContext.createImageData(width, height);
    for (var y = 0; y < height; y++) {
      for (var x = 0; x < width; x++) {
        var position = axis === 'row' ? y / height : x / width;
        var v = values[Math.min(values.length - 1, Math.floor(position * values.length))];
        var gray = Math.max(0, Math.min(255, 128 + (v / scale) * 127));
        var p = (y * width + x) * 4;
        image.data[p] = image.data[p + 1] = image.data[p + 2] = gray;
        image.data[p + 3] = 255;
      }
    }
    stripeContext.putImageData(image, 0, 0);
  }

  var VERDICTS = {
    dark: ['暗すぎます', '照明に照らされた明るい面を映してください'],
    saturated: ['明るすぎます', '照明から少し離すか、白い壁を映してください'],
    none: ['チラつきは検出されません', '縞模様は見つかりませんでした'],
    weak: ['弱いチラつきあり', '縞が少し出ています'],
    strong: ['チラつきあり', '縞がはっきり出ています'],
  };
  var HINTS = {
    east: '100Hz付近です。東日本の電源(50Hz)由来のチラつきと考えられます。',
    west: '120Hz付近です。西日本の電源(60Hz)由来のチラつきと考えられます。',
    pwm: '高い周波数です。LEDの調光(PWM)によるチラつきの可能性があります。',
    other: '周波数は目安です。設定の「校正」をすると精度が上がります。',
  };

  function showResult() {
    var r = current;
    if (!r) return;
    var level = C.levelOf(r),
      detected = C.isDetected(level),
      hertz = C.hertzOf(r.cycles, readoutMs);
    verdict.dataset.level = level;
    $('verdictTitle').textContent = VERDICTS[level][0];
    $('verdictSub').textContent = VERDICTS[level][1];
    if (detected && r.depth > maxDepth) maxDepth = r.depth;
    if (detected && !detectedOnce) {
      detectedOnce = true;
      log(
        'チラつきを検出しました(約 ' +
          Math.round(hertz) +
          'Hz / 明暗差 ' +
          (r.depth * 100).toFixed(1) +
          '% / ' +
          (currentAxis === 'row' ? '横縞' : '縦縞') +
          ')',
      );
    }
    $('hertzText').textContent = detected ? '約 ' + Math.round(hertz) + ' Hz' : '—';
    $('depthText').textContent = detected ? (r.depth * 100).toFixed(1) + ' %' : '—';
    $('maxDepthText').textContent = maxDepth > 0 ? (maxDepth * 100).toFixed(1) + ' %' : '—';
    $('snrText').textContent = detected
      ? (r.snr >= 1000 ? '1000+' : r.snr.toFixed(r.snr >= 100 ? 0 : 1)) + ' 倍'
      : '—';
    $('cyclesText').textContent = detected ? r.cycles.toFixed(1) + ' 本' : '—';
    $('levelText').textContent = Math.round((r.mean / 255) * 100) + ' %';
    $('hintText').textContent = detected
      ? HINTS[C.sourceOf(hertz)]
      : level === 'none'
        ? 'シャッター速度を変えられる端末では、設定で速くすると検出しやすくなります。'
        : '';
    drawProfile(r);
    drawSpectrum(r, level);
  }

  function colorOf(name) {
    return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  }

  function graphOf(canvas) {
    var ratio = window.devicePixelRatio || 1,
      w = canvas.clientWidth,
      h = canvas.clientHeight;
    if (canvas.width !== Math.round(w * ratio) || canvas.height !== Math.round(h * ratio)) {
      canvas.width = Math.round(w * ratio);
      canvas.height = Math.round(h * ratio);
    }
    var context = canvas.getContext('2d');
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.clearRect(0, 0, w, h);
    return { context: context, w: w, h: h };
  }

  function drawProfile(r) {
    var g = graphOf($('profileGraph')),
      c = g.context,
      values = r.detrended,
      scale = scaleOf(r);
    c.strokeStyle = colorOf('--outline-variant');
    c.beginPath();
    c.moveTo(0, g.h / 2);
    c.lineTo(g.w, g.h / 2);
    c.stroke();
    c.strokeStyle = colorOf('--primary');
    c.lineWidth = 1.5;
    c.beginPath();
    for (var i = 0; i < values.length; i++) {
      var x = (i / (values.length - 1)) * g.w,
        y = g.h / 2 - (values[i] / scale) * (g.h / 2 - 6);
      if (i === 0) c.moveTo(x, y);
      else c.lineTo(x, y);
    }
    c.stroke();
  }

  function drawSpectrum(r, level) {
    var g = graphOf($('spectrumGraph')),
      c = g.context,
      top = 18,
      bottom = 18,
      plotHeight = g.h - top - bottom;
    var largest = 1e-9;
    for (var k = r.kMin; k <= r.kMax; k++) largest = Math.max(largest, Math.sqrt(r.power[k]));
    var barWidth = g.w / (r.kMax - r.kMin + 1),
      detected = C.isDetected(level);
    for (k = r.kMin; k <= r.kMax; k++) {
      var amount = Math.sqrt(r.power[k]) / largest;
      c.fillStyle =
        detected && k === r.peakIndex
          ? colorOf(level === 'strong' ? '--primary' : '--tertiary')
          : colorOf('--outline-variant');
      c.fillRect(
        (k - r.kMin) * barWidth,
        top + plotHeight * (1 - amount),
        Math.max(1, barWidth - 1),
        plotHeight * amount,
      );
    }
    /* 雑音の目安の線 */
    var noiseY = top + plotHeight * (1 - Math.sqrt(r.noise) / largest);
    c.strokeStyle = colorOf('--on-surface-variant');
    c.setLineDash([4, 4]);
    c.beginPath();
    c.moveTo(0, noiseY);
    c.lineTo(g.w, noiseY);
    c.stroke();
    c.setLineDash([]);

    c.fillStyle = colorOf('--on-surface-variant');
    c.font = '11px sans-serif';
    c.textBaseline = 'bottom';
    c.textAlign = 'left';
    c.fillText(say('{数}Hz', { 数: Math.round(C.hertzOf(r.kMin, readoutMs)) }), 4, g.h - 2);
    c.textAlign = 'right';
    c.fillText(say('{数}Hz', { 数: Math.round(C.hertzOf(r.kMax, readoutMs)) }), g.w - 4, g.h - 2);
    if (detected) {
      var peakX = (r.peakIndex - r.kMin + 0.5) * barWidth,
        onRight = peakX > g.w * 0.7;
      c.textAlign = onRight ? 'right' : 'left';
      c.textBaseline = 'top';
      c.fillStyle = colorOf('--on-surface');
      c.fillText(
        say('約{数}Hz', { 数: Math.round(C.hertzOf(r.cycles, readoutMs)) }),
        peakX + (onRight ? -4 : 4),
        2,
      );
    }
  }

  /* ---- 校正 ---- */

  function calibrate(targetHz) {
    if (!running || !C.isDetected(C.levelOf(current))) {
      calibrateText.textContent = 'チラつきが検出されている時に押してください。';
      log.warn('校正できませんでした(チラつきが検出されていません)');
      return;
    }
    var ms = C.readoutFromCalibration(current.cycles, targetHz);
    if (ms === null) {
      calibrateText.textContent = '校正できませんでした(値が範囲外です)。';
      log.warn('校正できませんでした(縞 ' + current.cycles.toFixed(1) + '本 / ' + targetHz + 'Hz)');
      return;
    }
    saveReadout(ms);
    calibrateText.textContent = say('{周波数}Hzとして校正しました(読み取り時間 {時間} ms)。', {
      周波数: targetHz,
      時間: ms.toFixed(1),
    });
    log('校正しました(' + targetHz + 'Hz / 読み取り時間 ' + ms.toFixed(1) + 'ms)');
    showResult();
  }

  /* ---- 操作 ---- */

  cameraBtn.addEventListener('click', function () {
    if (running) stop();
    else
      start().catch(function (e) {
        log.error('カメラの開始でエラーが発生しました', e);
      });
  });
  pauseBtn.addEventListener('click', function () {
    paused = !paused;
    pauseBtn.textContent = paused ? '再開' : '一時停止';
    statusText.textContent = paused ? '一時停止しています' : '計測中…';
    if (paused) video.pause();
    else video.play().catch(function () {});
  });
  resetBtn.addEventListener('click', function () {
    resetMeasurement();
    $('hintText').textContent = '測り直しています…';
  });
  exposureRange.addEventListener('input', applyExposure);
  $('calibrateEastBtn').addEventListener('click', function () {
    calibrate(100);
  });
  $('calibrateWestBtn').addEventListener('click', function () {
    calibrate(120);
  });
  $('readoutResetBtn').addEventListener('click', function () {
    saveReadout(C.SETTINGS.DEFAULT_READOUT_MS);
    calibrateText.textContent = '初期値に戻しました。';
    log('読み取り時間を初期値に戻しました');
  });
  readoutInput.addEventListener('change', function () {
    var ms = Number(readoutInput.value);
    if (ms >= C.SETTINGS.READOUT_MIN_MS && ms <= C.SETTINGS.READOUT_MAX_MS) saveReadout(ms);
    else readoutInput.value = readoutMs.toFixed(1);
  });
  ToolKit.addCleanup(function () {
    if (!running) return false;
    running = false;
    unlockScreen();
    return true;
  }, '計測');
  document.addEventListener('visibilitychange', function () {
    if (document.hidden && running) stop();
  });

  /* 許可済みなら開いてすぐ測る。まだなら「カメラを許可」を出す */
  ToolKit.permissionStateOf('camera').then(function (state) {
    if (state === 'granted' && !running)
      start().catch(function (e) {
        log.error('カメラの開始でエラーが発生しました', e);
      });
    else if (state === 'denied')
      statusText.textContent = 'カメラの利用が許可されていません。ブラウザの設定で許可してください';
  });
  log.started('読み取り時間 ' + readoutMs.toFixed(1) + 'ms');
})();
