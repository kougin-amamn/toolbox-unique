/* デフォルメ工房の画面の動き。画像を処理の大きさに縮め、設定とゆがみの指定を Worker に送り、結果を出す。
   ゆがみは元の画像を押して置く。計算は deform-studio-core.js(Worker の中)。共通の log・I18n を使う */
(function () {
  'use strict';
  var $ = function (id) {
    return document.getElementById(id);
  };
  var SLIDERS = [
    'colors',
    'simplify',
    'line',
    'warpRadius',
    'warpStrength',
    'diameter',
    'space',
    'range',
    'passes',
    'area',
    'mergeColor',
    'edge',
    'strength',
    'curve',
    'gap',
    'smoothing',
    'corner',
    'minLength',
    'lineError',
    'arcError',
    'curveError',
    'lineBias',
    'arcBias',
    'join',
  ];
  /* 境界線の絵の色(形の種類。deform-studio-geometry.js の色と同じ) */
  var LEGEND = [
    ['直線', '#c93136', 'lines'],
    ['円弧', '#1e68d5', 'arcs'],
    ['ベジェ', '#008450', 'curves'],
    ['固定した角', '#f98f0c', 'corners'],
    ['補った所', '#b51cc1', 'repairs'],
  ];
  var WAIT_MS = 250, // 設定を変えてから処理し直すまで
    MOVE = 0.025; // 矢印キーで動かす量(画像の幅・高さに対して)

  var image = null,
    source = null, // 処理の大きさに縮めた元の画像(ImageData)
    result = null,
    diagnostic = null,
    stats = null,
    view = 'result',
    lineColor = 'ink',
    warpMode = 'enlarge',
    points = [], // { x, y, mode }(x・y は 0〜1)
    cursor = null,
    worker = null,
    run = 0,
    timer = 0;

  function say(text, vars) {
    return window.I18n ? I18n.say(text, vars) : log.format(text, vars);
  }

  function show(screen) {
    $('startScreen').hidden = screen !== 'start';
    $('workScreen').hidden = screen !== 'work';
  }

  function pressed(selector, chosen) {
    Array.prototype.forEach.call(document.querySelectorAll(selector), function (button) {
      button.setAttribute('aria-pressed', String(button === chosen));
    });
  }

  /* ---- 設定 ---- */

  function showValue(id) {
    var input = $(id);
    $(id + 'Value').textContent = input.value + (input.dataset.unit || '');
  }

  function settingsOf() {
    var settings = { bilateral: $('bilateral').checked, lineColor: lineColor };
    SLIDERS.forEach(function (id) {
      settings[id] = Number($(id).value);
    });
    var radius = settings.warpRadius / 100,
      strength = settings.warpStrength / 100;
    settings.points = points.map(function (p) {
      return {
        x: p.x,
        y: p.y,
        radius: radius,
        strength: p.mode === 'enlarge' ? 0.7 * strength : -strength,
      };
    });
    return settings;
  }

  /* ---- 読み込み ---- */

  function load(url) {
    var next = new Image();
    next.src = url;
    return next.decode().then(function () {
      image = next;
      points = [];
      cursor = null;
      log.info('画像を読みました(' + next.naturalWidth + '×' + next.naturalHeight + ')');
      show('work');
      prepare();
    });
  }

  /* 処理の大きさ(長辺)に縮める */
  function prepare() {
    var cap = Number($('resolution').value),
      fit = Math.min(1, cap / Math.max(image.naturalWidth, image.naturalHeight)),
      width = Math.max(1, Math.round(image.naturalWidth * fit)),
      height = Math.max(1, Math.round(image.naturalHeight * fit)),
      canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    var ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(image, 0, 0, width, height);
    source = ctx.getImageData(0, 0, width, height);
    result = diagnostic = stats = null;
    process();
  }

  /* ---- 処理 ---- */

  function schedule() {
    clearTimeout(timer);
    $('saveBtn').disabled = true;
    timer = setTimeout(process, WAIT_MS);
  }

  function stopWorker() {
    if (worker) worker.terminate();
    worker = null;
  }

  function process() {
    if (!source) return;
    clearTimeout(timer);
    var my = ++run,
      started = performance.now(),
      pixels = new Uint8ClampedArray(source.data);
    stopWorker();
    try {
      worker = new Worker('./deform-studio-worker.js');
    } catch (e) {
      log.error('処理の準備でエラーが発生しました', e);
      $('status').textContent = say('このブラウザでは処理できません。');
      return;
    }
    $('saveBtn').disabled = true;
    $('status').textContent = say('処理しています…');
    worker.onerror = function (e) {
      e.preventDefault();
      if (my !== run) return;
      stopWorker();
      log.error('処理でエラーが発生しました', e.message);
      $('status').textContent = say('処理できませんでした。解像度を下げてやり直してください。');
    };
    worker.onmessage = function (event) {
      var data = event.data;
      if (data.run !== my) return;
      stopWorker();
      if (data.error) {
        log.error('処理でエラーが発生しました', data.error);
        $('status').textContent = say('処理できませんでした。解像度を下げてやり直してください。');
        return;
      }
      result = new ImageData(data.pixels, source.width, source.height);
      diagnostic = new ImageData(data.diagnostic, source.width, source.height);
      stats = data.stats;
      var ms = Math.round(performance.now() - started);
      $('status').textContent = say('できました({幅}×{高さ} / {時間}ms)', {
        幅: source.width,
        高さ: source.height,
        時間: ms,
      });
      $('statsText').textContent = say('{色数} 色 / {面} 面(うち {統合} 面を統合)', {
        色数: stats.colors,
        面: stats.regions,
        統合: stats.merged,
      });
      $('saveBtn').disabled = false;
      log.info(
        '処理しました(' +
          source.width +
          '×' +
          source.height +
          ' / ' +
          stats.colors +
          '色 / 面 ' +
          stats.regions +
          ' / 統合 ' +
          stats.merged +
          ' / 補完 ' +
          stats.repairs +
          ' / 直線 ' +
          stats.lines +
          ' / 円弧 ' +
          stats.arcs +
          ' / ベジェ ' +
          stats.curves +
          ' / ゆがみ ' +
          points.length +
          ' / ' +
          ms +
          'ms)',
      );
      draw();
    };
    worker.postMessage(
      {
        run: my,
        pixels: pixels,
        width: source.width,
        height: source.height,
        settings: settingsOf(),
      },
      [pixels.buffer],
    );
  }

  /* ---- 表示 ---- */

  function draw() {
    if (!source) return;
    var canvas = $('view'),
      marks = $('marks'),
      shown = view === 'source' ? source : view === 'shape' ? diagnostic : result;
    shown = shown || source;
    canvas.width = marks.width = source.width;
    canvas.height = marks.height = source.height;
    canvas.getContext('2d').putImageData(shown, 0, 0);
    drawMarks();
    showLegend();
    $('frame').classList.toggle('placing', view === 'source');
    $('warpHint').textContent = say(
      view === 'source'
        ? 'ゆがめたい所を押します(矢印キーで動かし、Enter でも置けます)。'
        : '「元の画像」を表示して、ゆがめたい所を押します。',
    );
    $('undoBtn').disabled = $('clearBtn').disabled = !points.length;
  }

  /* 境界線を表示している時だけ、形の種類ごとの数を色見本と一緒に出す */
  function showLegend() {
    var legend = $('legend');
    legend.hidden = view !== 'shape' || !stats;
    if (legend.hidden) return;
    legend.replaceChildren.apply(
      legend,
      LEGEND.map(function (item) {
        var span = document.createElement('span');
        span.style.borderLeftColor = item[1];
        span.textContent = say(item[0]) + ' ' + stats[item[2]];
        return span;
      }),
    );
  }

  function cssColor(name) {
    return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || '#888';
  }

  function drawMarks() {
    var canvas = $('marks'),
      ctx = canvas.getContext('2d'),
      width = canvas.width,
      height = canvas.height,
      size = Math.max(width, height),
      radius = (Number($('warpRadius').value) / 100) * size;
    ctx.clearRect(0, 0, width, height);
    if (view !== 'source') return;
    ctx.lineWidth = Math.max(1.5, size * 0.004);
    points.forEach(function (p) {
      var color = cssColor(p.mode === 'enlarge' ? '--primary' : '--tertiary');
      ctx.beginPath();
      ctx.arc(p.x * width, p.y * height, radius, 0, 2 * Math.PI);
      ctx.setLineDash([size * 0.012, size * 0.008]);
      ctx.strokeStyle = color;
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(p.x * width, p.y * height, size * 0.008, 0, 2 * Math.PI);
      ctx.setLineDash([]);
      ctx.fillStyle = color;
      ctx.fill();
    });
    if (cursor) {
      ctx.beginPath();
      ctx.arc(cursor.x * width, cursor.y * height, size * 0.02, 0, 2 * Math.PI);
      ctx.setLineDash([]);
      ctx.strokeStyle = '#ffffff';
      ctx.stroke();
    }
  }

  function addPoint(x, y) {
    points.push({ x: x, y: y, mode: warpMode });
    draw();
    schedule();
  }

  /* ---- 保存 ---- */

  function save() {
    if (!result) return;
    var canvas = document.createElement('canvas');
    canvas.width = result.width;
    canvas.height = result.height;
    canvas.getContext('2d').putImageData(result, 0, 0);
    canvas.toBlob(function (blob) {
      if (!blob) {
        $('status').textContent = say('PNG にできませんでした。');
        log.warn('保存する画像を作れませんでした(' + result.width + '×' + result.height + ')');
        return;
      }
      var stamp = new Date().toISOString().replace(/[-:]/g, '').slice(0, 13),
        link = document.createElement('a');
      link.href = URL.createObjectURL(blob);
      link.download = 'deform-' + stamp + '.png';
      link.dataset.log = '画像のダウンロード';
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(function () {
        URL.revokeObjectURL(link.href);
      }, 10000);
      log.info('保存しました(' + result.width + '×' + result.height + ')');
    }, 'image/png');
  }

  /* ---- 操作 ---- */

  $('fileInput').addEventListener('change', function () {
    var file = this.files && this.files[0];
    this.value = '';
    if (!file) return;
    var url = URL.createObjectURL(file);
    $('startStatus').textContent = '';
    load(url)
      .catch(function (e) {
        log.warn('画像を読めませんでした', e);
        show('start');
        $('startStatus').textContent = say('画像を読めませんでした。別の画像を選んでください。');
      })
      .then(function () {
        URL.revokeObjectURL(url);
      });
  });

  $('sampleBtn').addEventListener('click', function () {
    load('./deform-studio-sample.png').catch(function (e) {
      log.error('見本の読み込みでエラーが発生しました', e);
      $('startStatus').textContent = say('見本を読めませんでした。');
    });
  });

  $('otherBtn').addEventListener('click', function () {
    run++;
    stopWorker();
    clearTimeout(timer);
    image = source = result = diagnostic = stats = null;
    show('start');
  });

  $('saveBtn').addEventListener('click', save);

  Array.prototype.forEach.call(document.querySelectorAll('[data-view]'), function (button) {
    button.addEventListener('click', function () {
      view = button.dataset.view;
      pressed('[data-view]', button);
      draw();
    });
  });

  Array.prototype.forEach.call(document.querySelectorAll('[data-line-color]'), function (button) {
    button.addEventListener('click', function () {
      lineColor = button.dataset.lineColor;
      pressed('[data-line-color]', button);
      schedule();
    });
  });

  Array.prototype.forEach.call(document.querySelectorAll('[data-warp]'), function (button) {
    button.addEventListener('click', function () {
      warpMode = button.dataset.warp;
      pressed('[data-warp]', button);
    });
  });

  SLIDERS.forEach(function (id) {
    showValue(id);
    $(id).addEventListener('input', function () {
      showValue(id);
      if (id === 'warpRadius') drawMarks();
      schedule();
    });
  });

  $('bilateral').addEventListener('change', function () {
    ['diameter', 'space', 'range', 'passes'].forEach(function (id) {
      $(id).disabled = !$('bilateral').checked;
    });
    schedule();
  });

  $('resolution').addEventListener('change', function () {
    if (image) prepare();
  });

  $('undoBtn').addEventListener('click', function () {
    points.pop();
    draw();
    schedule();
  });

  $('clearBtn').addEventListener('click', function () {
    points = [];
    draw();
    schedule();
  });

  $('frame').addEventListener('click', function (event) {
    if (!source) return;
    if (view !== 'source') {
      pressed('[data-view]', document.querySelector('[data-view="source"]'));
      view = 'source';
      draw();
      return;
    }
    var box = $('view').getBoundingClientRect();
    addPoint((event.clientX - box.left) / box.width, (event.clientY - box.top) / box.height);
  });

  $('frame').addEventListener('keydown', function (event) {
    var moves = {
      ArrowLeft: [-MOVE, 0],
      ArrowRight: [MOVE, 0],
      ArrowUp: [0, -MOVE],
      ArrowDown: [0, MOVE],
    };
    if (!source || view !== 'source' || (!moves[event.key] && event.key !== 'Enter')) return;
    event.preventDefault();
    cursor = cursor || { x: 0.5, y: 0.5 };
    if (event.key === 'Enter') {
      addPoint(cursor.x, cursor.y);
      return;
    }
    cursor.x = Math.max(0, Math.min(1, cursor.x + moves[event.key][0]));
    cursor.y = Math.max(0, Math.min(1, cursor.y + moves[event.key][1]));
    drawMarks();
  });

  $('frame').addEventListener('blur', function () {
    cursor = null;
    drawMarks();
  });

  document.addEventListener('i18n-ready', draw);
})();
