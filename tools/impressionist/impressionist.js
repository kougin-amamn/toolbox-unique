/* 印象派アトリエの画面の動き(読み込み・解析・筆の多層描画とアニメーション・描き方の設定・比較・保存・絵の具の質感)。
   画像を長辺 1024px に縮めて Worker(impressionist-worker.js)で解析と筆の配置を行い、届いた層から
   ImpressionistRenderer(WebGL2)で描いていく。設定は impressionist-presets.json。共通の log・ToolKit・I18n を使う */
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
    'layer-under': '下塗り',
    'layer-form': '基本形状',
    'layer-color': '色彩',
    'layer-detail': '細部',
    'layer-light': '光',
  };
  var FRAMES_PER_LAYER = 75; // アニメーションで、1つの層を描くのにかけるフレームの数(約 1.2 秒)
  var STORAGE_KEY = 'impressionist-settings';
  var VALUE_KEYS = [
    'light',
    'saturation',
    'division',
    'direction',
    'brush',
    'omission',
    'density',
    'accent',
    'thickness',
    'shadow',
    'softness',
    'curve',
  ];
  var EFFECT_KEYS = [
    'light',
    'color',
    'smooth',
    'direction',
    'division',
    'shadow',
    'edges',
    'texture',
  ];
  var VIEWS = { painting: 0, height: 1, normal: 2 }; // 絵の canvas(WebGL)で見せる物
  var MAX_SEED = 99999;
  var LEGENDS = {
    height: '絵の具の厚み(筆を重ねた所ほど厚い)です。黒 0 〜 白 厚い。陰影の元になります。',
    normal:
      '厚みの傾き(法線)を色で表した物です。平らな所は薄紫、右上がりの傾きは赤み、上向きの傾きは緑みになります。',
    painting:
      '筆触だけで描いた絵です。下塗り → 基本形状 → 色彩 → 細部 → 光の順に、大きな筆から小さな筆へ重ねています。元の写真の画素は使っていません。',
    error:
      '描いた絵と、色彩補正の後の画像との色の差(OKLab)です。紫 0 〜 黄 0.2 以上。全部を写真に合わせることは目的にしていません。',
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
    previewContext = preview.getContext('2d'),
    paintCanvas = $('paint'),
    P = window.ImpressionistPlanner;
  var presets = null,
    worker = null,
    source = null,
    result = null,
    currentMap = 'original',
    startedAt = 0,
    renderer = null,
    queue = [],
    painted = 0,
    finished = false,
    skipping = false,
    animating = false,
    errorImage = null,
    run = 0,
    choice = null,
    maxSize = 0;

  var language = window.I18n && I18n.language === 'en' ? 'en' : 'ja';

  function say(text, vars) {
    return window.I18n ? I18n.say(text, vars) : log.format(text, vars);
  }

  function textOf(value) {
    return typeof value === 'string' ? value : value[language] || value.ja;
  }

  function show(screen) {
    $('startScreen').hidden = screen !== 'start';
    $('workScreen').hidden = screen !== 'work';
  }

  /* ---- 設定 ---- */

  /* 描き方の選択(プリセット・0〜100 の値・効果の ON / OFF・シード)。この端末に覚えておく */
  function defaultChoice() {
    var first = presets.presets[0];
    var effects = {};
    EFFECT_KEYS.forEach(function (k) {
      effects[k] = true;
    });
    return {
      preset: first.id,
      values: Object.assign({}, first.values),
      effects: effects,
      seed: presets.fixed.seed,
    };
  }

  function loadChoice() {
    var base = defaultChoice();
    try {
      var saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
      if (!saved) return base;
      VALUE_KEYS.forEach(function (k) {
        var v = saved.values && Number(saved.values[k]);
        if (v >= 0 && v <= 100) base.values[k] = v;
      });
      EFFECT_KEYS.forEach(function (k) {
        if (saved.effects && typeof saved.effects[k] === 'boolean')
          base.effects[k] = saved.effects[k];
      });
      if (saved.seed >= 1 && saved.seed <= MAX_SEED) base.seed = Math.round(saved.seed);
      base.preset = presetOf(saved.preset) ? saved.preset : null;
    } catch (e) {
      log.warn('描き方の設定を読み込めなかったので初期値にしました', e);
    }
    return base;
  }

  function saveChoice() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(choice));
    } catch (e) {
      log.warn('描き方の設定を保存できませんでした(このページだけ有効です)', e);
    }
  }

  function presetOf(id) {
    return presets.presets.find(function (p) {
      return p.id === id;
    });
  }

  /* 0〜100 の値を mapping の [最小, 最大] で内部の値に直し、切った効果を外す */
  function settingsOf(current) {
    var settings = Object.assign({ layers: presets.layers }, presets.fixed);
    Object.keys(presets.mapping).forEach(function (key) {
      var value = current.values[key] / 100;
      Object.keys(presets.mapping[key]).forEach(function (name) {
        var range = presets.mapping[key][name];
        settings[name] = range[0] + (range[1] - range[0]) * value;
      });
    });
    var effects = current.effects;
    if (!effects.light) {
      settings.toneContrast = 1;
      settings.toneLift = 0;
    }
    if (!effects.color) settings.chroma = 1;
    if (!effects.smooth) settings.smoothRadius = 0;
    if (!effects.direction) settings.directionStrength = 0;
    if (!effects.division) settings.division = 0;
    if (!effects.shadow) settings.shadowShift = 0;
    if (!effects.edges) settings.softness = 1;
    if (!effects.texture) settings.relief = 0;
    settings.bristle = effects.texture ? presets.fixed.bristle : 0;
    settings.seed = current.seed;
    return settings;
  }

  function showChoice() {
    Array.prototype.forEach.call($('presetChips').querySelectorAll('.chip'), function (chip) {
      chip.setAttribute('aria-pressed', String(chip.dataset.preset === choice.preset));
    });
    Array.prototype.forEach.call(document.querySelectorAll('[data-value]'), function (input) {
      input.value = choice.values[input.dataset.value];
      $(input.dataset.value + 'Value').textContent = input.value;
    });
    Array.prototype.forEach.call(document.querySelectorAll('[data-effect]'), function (box) {
      box.checked = choice.effects[box.dataset.effect];
    });
    $('seedInput').value = choice.seed;
  }

  function buildPresetChips() {
    var box = $('presetChips');
    presets.presets.forEach(function (preset) {
      var chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'chip';
      chip.dataset.preset = preset.id;
      chip.dataset.log = textOf(preset.name);
      chip.textContent = textOf(preset.name);
      box.append(chip);
    });
  }

  /* 設定を変えた時: 覚えて、同じ写真を描き直す(アニメーションは飛ばす) */
  function changeChoice() {
    saveChoice();
    showChoice();
    if (source) request('update');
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

  /* ---- 解析と筆の配置(Worker) ---- */

  function begin(imageData) {
    source = imageData;
    preview.width = imageData.width;
    preview.height = imageData.height;
    previewContext.putImageData(imageData, 0, 0);
    if (!setUpRenderer(imageData.width, imageData.height)) return;
    result = null;
    $('startStatus').textContent = '';
    show('work');
    setMap('original');
    request('start');
  }

  /* 解析(写真が変わった時・解析の設定が変わった時)と筆の配置を頼む。前の依頼の結果は捨てる */
  function request(kind) {
    run++;
    if (!worker) {
      worker = new Worker('./impressionist-worker.js');
      worker.onmessage = onWorkerMessage;
      worker.onerror = function (e) {
        fail(e);
      };
      kind = 'start';
    }
    queue = [];
    painted = 0;
    finished = false;
    errorImage = null;
    skipping = kind === 'update';
    var settings = settingsOf(choice);
    renderer.setTexture({ relief: settings.relief, bristle: settings.bristle });
    renderer.reset(source.width, source.height);
    setMapsEnabled(!!result, ['error']);
    $('layerChips').hidden = true;
    $('compareRow').hidden = true;
    $('saveBtn').disabled = true;
    $('skipBtn').hidden = kind === 'update';
    $('cancelBtn').hidden = false;
    $('otherBtn').hidden = true;
    $('statusText').textContent = kind === 'update' ? '描き直しています…' : '解析しています…';
    startedAt = performance.now();
    var message = { type: kind, run: run, settings: settings };
    if (kind === 'start') {
      var pixels = new Uint8ClampedArray(source.data);
      message.width = source.width;
      message.height = source.height;
      message.pixels = pixels;
      worker.postMessage(message, [pixels.buffer]);
    } else worker.postMessage(message);
  }

  function onWorkerMessage(event) {
    var message = event.data;
    if (message.run !== run) return;
    if (message.type === 'progress') {
      $('statusText').textContent = say('解析しています…({段階})', {
        段階: say(STEPS[message.step]),
      });
    } else if (message.type === 'analysis') {
      result = message;
      var total = Math.round(performance.now() - startedAt);
      $('statusText').textContent = '筆を置く場所を決めています…';
      showTimings(message.timings);
      setMapsEnabled(true, ['error']);
      if (currentMap === 'original') setMap('painting');
      else drawMap();
      $('skipBtn').hidden = skipping;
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
    } else if (message.type === 'layer') {
      var index = renderer.addLayer(message.strokes);
      queue.push({
        index: index,
        id: message.id,
        count: message.strokes.length / P.FIELDS,
        drawn: 0,
      });
      log(
        '層を描きました(' +
          message.id +
          ' / ' +
          message.strokes.length / P.FIELDS +
          '本 / ' +
          message.ms +
          'ms)',
      );
      animate();
    } else if (message.type === 'done') {
      finished = true;
      errorImage = message.error;
      showTimings(message.timings);
      log(
        '描き終えました(筆 ' +
          message.strokes +
          '本 / 合計 ' +
          Math.round(performance.now() - startedAt) +
          'ms)',
      );
      animate();
    } else if (message.type === 'error') {
      fail(message.message);
    }
  }

  function showTimings(timings) {
    $('timingText').textContent = timings
      .map(function (t) {
        return say(STEPS[t.step]) + ' ' + t.ms + 'ms';
      })
      .join(' / ');
  }

  function fail(error) {
    stopWorker();
    $('statusText').textContent = '解析でエラーが発生しました。別の画像で試してください';
    $('cancelBtn').hidden = true;
    $('skipBtn').hidden = true;
    $('otherBtn').hidden = false;
    log.error('解析でエラーが発生しました', error);
  }

  function stopWorker() {
    if (worker) worker.terminate();
    worker = null;
  }

  /* ---- 描画とアニメーション ---- */

  function rendererOptions(onLost) {
    var settings = settingsOf(choice);
    return {
      paper: P.PAPER,
      feather: P.FEATHER,
      bristle: settings.bristle,
      relief: settings.relief,
      onLost: onLost,
    };
  }

  function setUpRenderer(width, height) {
    try {
      if (!renderer)
        renderer = ImpressionistRenderer.create(
          paintCanvas,
          rendererOptions(function (state) {
            if (state === 'lost') {
              $('statusText').textContent = '描画が中断されました。戻るまで待っています…';
              log.warn('WebGL の状態が失われました');
            } else {
              renderer.drawUpTo(renderer.layerCount() - 1);
              $('statusText').textContent = '描き直しました';
              log('WebGL の状態が戻ったので描き直しました');
            }
          }),
        );
      renderer.reset(width, height);
      return true;
    } catch (e) {
      $('startStatus').textContent = '描画の準備ができませんでした(WebGL2)';
      log.error('描画の準備でエラーが発生しました', e);
      return false;
    }
  }

  /* 届いた層を、1フレームずつ少しずつ描く。「最後まで飛ばす」の時と描き直しの時は残りを一度に描く */
  function animate() {
    if (animating) return;
    animating = true;
    requestAnimationFrame(frame);
  }

  function frame() {
    var current = queue[0];
    if (!current) {
      animating = false;
      if (finished) finishPainting();
      return;
    }
    var step = skipping ? current.count : Math.max(1, Math.ceil(current.count / FRAMES_PER_LAYER)),
      to = Math.min(current.count, current.drawn + step);
    renderer.draw(current.index, current.drawn, to);
    painted += to - current.drawn;
    current.drawn = to;
    $('statusText').textContent = say('描いています…({層} {本数} 本)', {
      層: say(STEPS['layer-' + current.id]),
      本数: painted.toLocaleString(),
    });
    if (current.drawn >= current.count) queue.shift();
    requestAnimationFrame(frame);
  }

  function finishPainting() {
    $('statusText').textContent = say('描き終えました(筆 {本数} 本)', {
      本数: painted.toLocaleString(),
    });
    $('skipBtn').hidden = true;
    $('cancelBtn').hidden = true;
    $('otherBtn').hidden = false;
    $('saveBtn').disabled = false;
    setMapsEnabled(true);
    setLayer(renderer.layerCount() - 1, false);
    if (currentMap === 'painting') {
      $('layerChips').hidden = false;
      $('compareRow').hidden = false;
    }
    updateCompare();
  }

  function setLayer(index, redraw) {
    Array.prototype.forEach.call($('layerChips').querySelectorAll('.chip'), function (chip) {
      chip.setAttribute('aria-pressed', String(Number(chip.dataset.layer) === index));
    });
    if (redraw) renderer.drawUpTo(index);
  }

  /* 比較: 元の写真の canvas を絵の上に重ね、左から値の % だけを見せる */
  function updateCompare() {
    var value = Number($('compareRange').value),
      on = currentMap === 'painting' && finished && value > 0;
    preview.classList.toggle('overlay', on);
    preview.style.clipPath = on ? 'inset(0 ' + (100 - value) + '% 0 0)' : '';
    if (currentMap === 'painting') {
      preview.hidden = !on;
      if (on) previewContext.putImageData(source, 0, 0);
    }
  }

  /* ---- 仕組みを見る ---- */

  function setMapsEnabled(enabled, except) {
    Array.prototype.forEach.call($('mapChips').querySelectorAll('.chip'), function (chip) {
      var off = (except || []).indexOf(chip.dataset.map) >= 0;
      chip.disabled = off || (!enabled && chip.dataset.map !== 'original');
    });
  }

  function setMap(name) {
    currentMap = name;
    Array.prototype.forEach.call($('mapChips').querySelectorAll('.chip'), function (chip) {
      chip.setAttribute('aria-pressed', String(chip.dataset.map === name));
    });
    var bar = $('legendBar');
    bar.hidden = !/^(importance|gradient|luminance|error)$/.test(name);
    bar.classList.toggle('gray', name !== 'importance' && name !== 'error');
    $('legendText').textContent = say(LEGENDS[name], {
      半径: result ? result.ranges.radius : '—',
      値: result ? result.ranges.gradientTop.toFixed(3) : '—',
    });
    var isPainting = name === 'painting',
      onPaint = name in VIEWS;
    if (onPaint && renderer) renderer.setView(VIEWS[name]);
    paintCanvas.hidden = !onPaint;
    preview.hidden = onPaint;
    $('layerChips').hidden = !(isPainting && finished);
    $('compareRow').hidden = !(isPainting && finished);
    preview.classList.remove('overlay');
    preview.style.clipPath = '';
    drawMap();
    if (isPainting) updateCompare();
  }

  function drawMap() {
    if (!source || currentMap in VIEWS) return;
    if (currentMap === 'error' && errorImage)
      return previewContext.putImageData(
        new ImageData(errorImage, source.width, source.height),
        0,
        0,
      );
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

  /* ---- 保存 ---- */

  /* 選んだ長辺で、筆のデータを別の canvas に描き直して保存する(解析はやり直さない) */
  function saveImage() {
    var long = Number($('saveSize').value),
      format = $('saveFormat').value,
      scale = long / Math.max(source.width, source.height),
      width = Math.round(source.width * scale),
      height = Math.round(source.height * scale),
      started = performance.now(),
      canvas = document.createElement('canvas'),
      saver = null;
    $('saveBtn').disabled = true;
    $('saveStatus').textContent = '保存する画像を作っています…';
    try {
      saver = ImpressionistRenderer.create(
        canvas,
        rendererOptions(function () {}),
      );
      saver.reset(width, height);
      for (var i = 0; i < renderer.layerCount(); i++) saver.addLayer(renderer.dataOf(i));
      saver.drawUpTo(renderer.layerCount() - 1);
    } catch (e) {
      if (saver) saver.dispose(true);
      $('saveBtn').disabled = false;
      $('saveStatus').textContent =
        'この大きさでは保存できませんでした。小さい大きさを選んでください';
      log.error('保存する画像を作る時にエラーが発生しました', e);
      return;
    }
    canvas.toBlob(
      function (blob) {
        saver.dispose(true);
        $('saveBtn').disabled = false;
        if (!blob) {
          $('saveStatus').textContent =
            'この大きさでは保存できませんでした。小さい大きさを選んでください';
          log.warn('保存する画像を作れませんでした(' + width + '×' + height + ')');
          return;
        }
        var stamp = new Date().toISOString().replace(/[-:]/g, '').slice(0, 13),
          link = document.createElement('a');
        link.href = URL.createObjectURL(blob);
        link.download = 'impressionist-' + stamp + '.' + (format === 'png' ? 'png' : 'jpg');
        link.dataset.log = '画像のダウンロード';
        document.body.append(link);
        link.click();
        link.remove();
        setTimeout(function () {
          URL.revokeObjectURL(link.href);
        }, 10000);
        var size = (blob.size / 1024 / 1024).toFixed(1);
        $('saveStatus').textContent = say('保存しました({幅}×{高さ} / {大きさ}MB)', {
          幅: width,
          高さ: height,
          大きさ: size,
        });
        log(
          '保存しました(' +
            width +
            '×' +
            height +
            ' / ' +
            format.toUpperCase() +
            ' / ' +
            size +
            'MB / ' +
            Math.round(performance.now() - started) +
            'ms)',
        );
      },
      'image/' + format,
      Number($('saveQuality').value) / 100,
    );
  }

  /* 端末が描ける大きさを超える保存の大きさは選べなくする */
  function limitSaveSizes() {
    Array.prototype.forEach.call($('saveSize').options, function (option) {
      option.disabled = maxSize > 0 && Number(option.value) > maxSize;
    });
    if ($('saveSize').selectedOptions[0].disabled) $('saveSize').value = '1024';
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
  $('layerChips').addEventListener('click', function (event) {
    var chip = event.target.closest('.chip');
    if (chip) setLayer(Number(chip.dataset.layer), true);
  });
  $('compareRange').addEventListener('input', updateCompare);
  $('presetChips').addEventListener('click', function (event) {
    var chip = event.target.closest('.chip');
    if (!chip) return;
    var preset = presetOf(chip.dataset.preset);
    choice.preset = preset.id;
    choice.values = Object.assign({}, preset.values);
    changeChoice();
  });
  Array.prototype.forEach.call(document.querySelectorAll('[data-value]'), function (input) {
    input.addEventListener('input', function () {
      $(input.dataset.value + 'Value').textContent = input.value;
    });
    input.addEventListener('change', function () {
      choice.values[input.dataset.value] = Number(input.value);
      choice.preset = null;
      changeChoice();
    });
  });
  Array.prototype.forEach.call(document.querySelectorAll('[data-effect]'), function (box) {
    box.addEventListener('change', function () {
      choice.effects[box.dataset.effect] = box.checked;
      changeChoice();
    });
  });
  $('seedInput').addEventListener('change', function () {
    var seed = Math.round(Number(this.value));
    if (seed >= 1 && seed <= MAX_SEED) {
      choice.seed = seed;
      changeChoice();
    } else this.value = choice.seed;
  });
  $('seedBtn').addEventListener('click', function () {
    choice.seed = (choice.seed % MAX_SEED) + 1;
    changeChoice();
  });
  $('detailBtn').addEventListener('click', function () {
    $('setBtn').click();
  });
  $('saveFormat').addEventListener('change', function () {
    $('qualityRow').hidden = this.value !== 'jpeg';
  });
  $('saveQuality').addEventListener('input', function () {
    $('qualityValue').textContent = this.value;
  });
  $('saveBtn').addEventListener('click', saveImage);
  $('skipBtn').addEventListener('click', function () {
    skipping = true;
  });
  $('cancelBtn').addEventListener('click', function () {
    stopWorker();
    queue = [];
    run++;
    log(result ? '描画を取り消しました' : '解析を取り消しました');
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

  /* WebGL2 で描く。使えない端末では、最初に案内して止める */
  function webglLimit() {
    try {
      var gl = document.createElement('canvas').getContext('webgl2');
      if (!gl) return 0;
      var dims = gl.getParameter(gl.MAX_VIEWPORT_DIMS);
      return Math.min(gl.getParameter(gl.MAX_RENDERBUFFER_SIZE), dims[0], dims[1]);
    } catch (e) {
      return 0;
    }
  }

  log.started.later();
  maxSize = webglLimit();
  var supported = maxSize > 0;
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
      choice = loadChoice();
      buildPresetChips();
      showChoice();
      limitSaveSizes();
      log.started(
        'WebGL2 ' +
          (supported ? 'あり(最大 ' + maxSize + 'px)' : 'なし') +
          ' / プリセット ' +
          (choice.preset || 'カスタム'),
      );
    })
    .catch(function (e) {
      $('startStatus').textContent =
        '設定のデータを読み込めませんでした。ページを読み込み直してください';
      $('fileLabel').hidden = true;
      log.error('設定のデータの読み込みでエラーが発生しました', e);
    });
})();
