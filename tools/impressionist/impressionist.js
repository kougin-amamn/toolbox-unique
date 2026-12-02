/* 印象派アトリエの画面の動き(段1: 読み込み・解析・仕組みを見る)。
   画像を長辺 1024px に縮めて Worker(impressionist-worker.js)で解析し、表示用の画像を切り替えて見せる。共通の log・ToolKit・I18n を使う */
(function () {
  'use strict';
  var $ = function (id) {
    return document.getElementById(id);
  };
  var MAX_FILE_BYTES = 50 * 1024 * 1024;
  var MAX_PIXELS = 40000000; // 4000 万画素より大きい画像は読まない(メモリのため)
  var MIN_LONG_SIDE = 64;
  var STEPS = {
    prepare: '前処理',
    smooth: '平滑化',
    tone: '局所トーン・色彩補正',
    structure: '方向場',
    importance: '重要度',
    maps: '表示の準備',
  };
  var LEGENDS = {
    original: '読み込んだ写真(長辺 1024px に縮めた物)です。',
    luminance:
      '線形RGBから求めた輝度 Y = 0.2126R + 0.7152G + 0.0722B を、見やすいように sRGB に直して表示しています(黒 0 〜 白 1)。',
    smoothed:
      '輝度を案内にしたガイドフィルターで、縁を保ったまま細部をならした画像です(半径 {半径}px)。',
    tone: '局所の平均の明るさをトーンカーブで動かし、局所の差を戻した画像です。明るい所の飛びと暗い所のつぶれを和らげます。',
    color:
      '局所トーンの後に、OKLCH の彩度を上げた画像です。色域の外は、明るさと色相を保って彩度を縮めています。',
    gradient: 'ならした明るさ(OKLab の L)の勾配の大きさです。黒 0 〜 白 = 上位 1% の値({値})。',
    direction:
      '構造テンソルから求めた、筆を置く向き(線)です。線が濃いほど向きの確信度が高く、薄い所は向きがはっきりしない所です。',
    importance:
      '描き込む大切さ(勾配 45%・局所の明るさのばらつき 30%・局所の色の差 25%。仮の重み)です。紫 0 〜 黄 1。',
  };

  var preview = $('preview'),
    previewContext = preview.getContext('2d');
  var presets = null,
    worker = null,
    source = null,
    result = null,
    currentMap = 'original',
    startedAt = 0;

  function say(text, vars) {
    return window.I18n ? I18n.say(text, vars) : log.format(text, vars);
  }

  function show(screen) {
    $('startScreen').hidden = screen !== 'start';
    $('workScreen').hidden = screen !== 'work';
  }

  /* ---- 設定 ---- */

  /* 0〜100 の値を、mapping の [最小, 最大] で内部の値に直す */
  function settingsOf(preset) {
    var settings = Object.assign({}, presets.fixed);
    Object.keys(presets.mapping).forEach(function (key) {
      var value = preset.values[key] / 100;
      Object.keys(presets.mapping[key]).forEach(function (name) {
        var range = presets.mapping[key][name];
        settings[name] = range[0] + (range[1] - range[0]) * value;
      });
    });
    return settings;
  }

  /* ---- 画像の読み込み ---- */

  function imageDataOf(drawable, width, height) {
    var long = presets.fixed.analysisLongSide,
      scale = Math.min(1, long / Math.max(width, height)),
      w = Math.max(1, Math.round(width * scale)),
      h = Math.max(1, Math.round(height * scale)),
      canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    var context = canvas.getContext('2d', { willReadFrequently: true });
    context.drawImage(drawable, 0, 0, w, h);
    return context.getImageData(0, 0, w, h);
  }

  function readFile(file) {
    if (!file || !presets) return;
    if (!/^image\/(jpeg|png|webp)$/.test(file.type))
      return refuse('JPEG・PNG・WebP の画像を選んでください', 'type');
    if (file.size > MAX_FILE_BYTES) return refuse('画像が大きすぎます(50MB まで)', 'size');
    $('startStatus').textContent = '画像を読み込んでいます…';
    /* 写真の向き(EXIF)はブラウザに任せ、自分では回さない */
    createImageBitmap(file).then(
      function (bitmap) {
        var w = bitmap.width,
          h = bitmap.height;
        if (w * h > MAX_PIXELS) {
          bitmap.close();
          return refuse('画像の画素数が多すぎます(4000 万画素まで)', 'pixels');
        }
        if (Math.max(w, h) < MIN_LONG_SIDE) {
          bitmap.close();
          return refuse('画像が小さすぎます(長辺 64px 以上)', 'small');
        }
        var data = imageDataOf(bitmap, w, h);
        bitmap.close();
        log('画像を読みました(' + w + '×' + h + ' → ' + data.width + '×' + data.height + ')');
        begin(data);
      },
      function (e) {
        refuse('この画像を読み込めませんでした。壊れているか、対応していない形式です', 'decode', e);
      },
    );
  }

  function refuse(message, reason, error) {
    $('startStatus').textContent = say(message);
    log.warn('画像を読み込めませんでした(' + reason + ')', error);
  }

  /* 試験用の合成画像(写真を持っていない時と、試験のため) */
  function sampleOf(name) {
    if (!presets) return;
    var w = 1024,
      h = 768,
      canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    var c = canvas.getContext('2d');
    if (name === 'sky') {
      var sky = c.createLinearGradient(0, 0, 0, h * 0.6);
      sky.addColorStop(0, '#2f5fa8');
      sky.addColorStop(0.7, '#e8a35a');
      sky.addColorStop(1, '#f6d27a');
      c.fillStyle = sky;
      c.fillRect(0, 0, w, h);
      var sun = c.createRadialGradient(700, 330, 10, 700, 330, 160);
      sun.addColorStop(0, 'rgba(255,250,220,1)');
      sun.addColorStop(1, 'rgba(255,220,150,0)');
      c.fillStyle = sun;
      c.fillRect(0, 0, w, h);
      c.fillStyle = '#3b4a3a';
      c.beginPath();
      c.moveTo(0, h * 0.58);
      for (var x = 0; x <= w; x += 8)
        c.lineTo(x, h * 0.58 - 40 * Math.sin(x / 120) - 20 * Math.sin(x / 37));
      c.lineTo(w, h);
      c.lineTo(0, h);
      c.fill();
      for (var y = Math.round(h * 0.7); y < h; y += 6) {
        c.fillStyle = 'rgba(240,190,120,' + (0.15 + 0.1 * Math.sin(y)) + ')';
        c.fillRect(0, y, w, 2);
      }
    } else if (name === 'rings') {
      c.fillStyle = '#f2efe6';
      c.fillRect(0, 0, w, h);
      for (var r = 360; r > 0; r -= 18) {
        c.fillStyle = (r / 18) % 2 ? '#3a6ea5' : '#f2efe6';
        c.beginPath();
        c.arc(340, 384, r, 0, Math.PI * 2);
        c.fill();
      }
      c.save();
      c.beginPath();
      c.rect(700, 0, 324, h);
      c.clip();
      c.translate(860, 384);
      c.rotate(-0.6);
      for (var s = -900; s < 900; s += 28) {
        c.fillStyle = (s / 28) % 2 ? '#c0503a' : '#f2efe6';
        c.fillRect(s, -900, 14, 1800);
      }
      c.restore();
    } else {
      var hues = ['#d94f3d', '#e8a33d', '#e6d84a', '#5aa34a', '#3d8fd9', '#7a4ad9'];
      hues.forEach(function (color, i) {
        c.fillStyle = color;
        c.fillRect((i * w) / hues.length, 0, w / hues.length + 1, h);
      });
      var shade = c.createLinearGradient(0, 0, 0, h);
      shade.addColorStop(0, 'rgba(255,255,255,0.55)');
      shade.addColorStop(0.5, 'rgba(255,255,255,0)');
      shade.addColorStop(1, 'rgba(0,0,0,0.6)');
      c.fillStyle = shade;
      c.fillRect(0, 0, w, h);
    }
    log('試験用の画像を作りました(' + name + ')');
    begin(imageDataOf(canvas, w, h));
  }

  /* ---- 解析 ---- */

  function begin(imageData) {
    stopWorker();
    source = imageData;
    result = null;
    preview.width = imageData.width;
    preview.height = imageData.height;
    previewContext.putImageData(imageData, 0, 0);
    setMap('original');
    setMapsEnabled(false);
    $('cancelBtn').hidden = false;
    $('otherBtn').hidden = true;
    $('timingText').textContent = '';
    $('startStatus').textContent = '';
    show('work');
    startedAt = performance.now();
    $('statusText').textContent = '解析しています…';
    worker = new Worker('./impressionist-worker.js');
    worker.onmessage = onWorkerMessage;
    worker.onerror = function (e) {
      fail(e);
    };
    var pixels = new Uint8ClampedArray(imageData.data);
    worker.postMessage(
      {
        type: 'start',
        width: imageData.width,
        height: imageData.height,
        pixels: pixels,
        settings: settingsOf(presets.presets[0]),
      },
      [pixels.buffer],
    );
  }

  function onWorkerMessage(event) {
    var message = event.data;
    if (message.type === 'progress') {
      $('statusText').textContent = say('解析しています…({段階})', {
        段階: say(STEPS[message.step]),
      });
    } else if (message.type === 'analysis') {
      result = message;
      stopWorker();
      var total = Math.round(performance.now() - startedAt);
      $('statusText').textContent = say('解析しました({時間} ミリ秒)', { 時間: total });
      $('timingText').textContent = message.timings
        .map(function (t) {
          return say(STEPS[t.step]) + ' ' + t.ms + 'ms';
        })
        .join(' / ');
      $('cancelBtn').hidden = true;
      $('otherBtn').hidden = false;
      setMapsEnabled(true);
      setMap('direction');
      log(
        '解析を終えました(合計 ' +
          total +
          'ms / ' +
          message.timings
            .map(function (t) {
              return t.step + ' ' + t.ms;
            })
            .join(' / ') +
          ')',
      );
    } else if (message.type === 'error') {
      fail(message.message);
    }
  }

  function fail(error) {
    stopWorker();
    $('statusText').textContent = '解析でエラーが発生しました。別の画像で試してください';
    $('cancelBtn').hidden = true;
    $('otherBtn').hidden = false;
    log.error('解析でエラーが発生しました', error);
  }

  function stopWorker() {
    if (worker) worker.terminate();
    worker = null;
  }

  /* ---- 仕組みを見る ---- */

  function setMapsEnabled(enabled) {
    Array.prototype.forEach.call($('mapChips').querySelectorAll('.chip'), function (chip) {
      chip.disabled = !enabled && chip.dataset.map !== 'original';
    });
  }

  function setMap(name) {
    currentMap = name;
    Array.prototype.forEach.call($('mapChips').querySelectorAll('.chip'), function (chip) {
      chip.setAttribute('aria-pressed', String(chip.dataset.map === name));
    });
    var bar = $('legendBar');
    bar.hidden = !(name === 'importance' || name === 'gradient' || name === 'luminance');
    bar.classList.toggle('gray', name !== 'importance');
    $('legendText').textContent = say(LEGENDS[name], {
      半径: result ? result.ranges.radius : '—',
      値: result ? result.ranges.gradientTop.toFixed(3) : '—',
    });
    drawMap();
  }

  function drawMap() {
    if (!source) return;
    if (currentMap === 'original' || !result) return previewContext.putImageData(source, 0, 0);
    if (currentMap === 'direction') return drawDirection();
    previewContext.putImageData(
      new ImageData(result.maps[currentMap], result.width, result.height),
      0,
      0,
    );
  }

  /* 方向場: 色彩補正の画像を暗くし、その上に格子ごとの向きを線で描く(濃さ = 確信度) */
  function drawDirection() {
    var grid = result.maps.direction,
      c = previewContext;
    c.putImageData(new ImageData(result.maps.color, result.width, result.height), 0, 0);
    c.fillStyle = 'rgba(0,0,0,0.55)';
    c.fillRect(0, 0, result.width, result.height);
    var half = grid.spacing * 0.42;
    c.lineCap = 'round';
    for (var row = 0; row < grid.rows; row++)
      for (var column = 0; column < grid.columns; column++) {
        var i = row * grid.columns + column,
          angle = grid.angle[i],
          x = (column + 0.5) * grid.spacing,
          y = (row + 0.5) * grid.spacing,
          dx = Math.cos(angle) * half,
          dy = Math.sin(angle) * half;
        c.strokeStyle = 'rgba(255,255,255,' + (0.15 + 0.85 * grid.confidence[i]) + ')';
        c.lineWidth = Math.max(1.5, grid.spacing / 10);
        c.beginPath();
        c.moveTo(x - dx, y - dy);
        c.lineTo(x + dx, y + dy);
        c.stroke();
      }
  }

  /* ---- 操作 ---- */

  $('fileInput').addEventListener('change', function () {
    readFile(this.files[0]);
    this.value = '';
  });
  Array.prototype.forEach.call(document.querySelectorAll('[data-sample]'), function (button) {
    button.addEventListener('click', function () {
      sampleOf(button.dataset.sample);
    });
  });
  $('mapChips').addEventListener('click', function (event) {
    var chip = event.target.closest('.chip');
    if (chip && !chip.disabled) setMap(chip.dataset.map);
  });
  $('cancelBtn').addEventListener('click', function () {
    stopWorker();
    log('解析を取り消しました');
    show('start');
  });
  $('otherBtn').addEventListener('click', function () {
    show('start');
  });
  ToolKit.addCleanup(function () {
    if (!worker) return false;
    stopWorker();
    return true;
  }, '解析');

  /* WebGL2 は段2から描画に使う。使えない端末では、最初に案内して止める */
  function hasWebgl2() {
    try {
      return !!document.createElement('canvas').getContext('webgl2');
    } catch (e) {
      return false;
    }
  }

  log.started.later();
  var supported = hasWebgl2();
  if (!supported) {
    $('unsupportedText').hidden = false;
    $('fileLabel').hidden = true;
    Array.prototype.forEach.call(document.querySelectorAll('[data-sample]'), function (b) {
      b.disabled = true;
    });
    log.warn('WebGL2 が使えないため、このツールは使えません');
  }
  fetch('./impressionist-presets.json')
    .then(function (response) {
      if (!response.ok) throw new Error('HTTP ' + response.status);
      return response.json();
    })
    .then(function (json) {
      presets = json;
      log.started(
        'WebGL2 ' + (supported ? 'あり' : 'なし') + ' / プリセット ' + json.presets.length,
      );
    })
    .catch(function (e) {
      $('startStatus').textContent =
        '設定のデータを読み込めませんでした。ページを読み込み直してください';
      $('fileLabel').hidden = true;
      log.error('設定のデータの読み込みでエラーが発生しました', e);
    });
})();
