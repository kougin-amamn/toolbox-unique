/* 筆跡診断の画面の動き。書く枠で点(位置・時刻・圧力)を記録し、HandwritingCore で測って結果を出す。
   お題・項目・診断の文は handwriting-diagnosis-data.json。共通の log・ToolKit・I18n を使う */
(function () {
  'use strict';
  var $ = function (id) {
    return document.getElementById(id);
  };
  var C = window.HandwritingCore;
  var LINE_WIDTH = 0.025; // 線の太さ(書く枠の高さに対して)
  var REPLAY_GAP_MS = 1000; // 再生で、ペンを離していた時間をここまでに縮める

  var language = window.I18n && I18n.language === 'en' ? 'en' : 'ja';
  var data = null,
    taskIndex = 0,
    strokes = [],
    activeStroke = null,
    penDown = false,
    written = [];

  var pad = $('pad'),
    canvas = $('padCanvas'),
    context = canvas.getContext('2d');

  function say(text, vars) {
    return window.I18n ? I18n.say(text, vars) : log.format(text, vars);
  }

  /* データの文は { ja, en } か、言語によらない文字列 */
  function textOf(value) {
    if (!value || typeof value === 'string') return value || '';
    return value[language] || value.ja;
  }

  function labelOf(task) {
    return typeof task.label === 'string' ? task.label : task.label.ja;
  }

  function colorOf(name) {
    return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  }

  function show(screen) {
    ['introScreen', 'taskScreen', 'resultScreen'].forEach(function (id) {
      $(id).hidden = id !== screen;
    });
    document.querySelector('.content').scrollTop = 0;
  }

  /* ---- 書く枠 ---- */

  function sizeCanvas(target) {
    var ratio = window.devicePixelRatio || 1,
      rect = target.getBoundingClientRect();
    target.width = Math.round(rect.width * ratio);
    target.height = Math.round(rect.height * ratio);
    return target.height;
  }

  function drawGuides() {
    var w = canvas.width,
      h = canvas.height;
    context.clearRect(0, 0, w, h);
    context.save();
    context.strokeStyle = colorOf('--outline-variant');
    context.lineWidth = Math.max(1, h / 300);
    context.setLineDash([h / 40, h / 40]);
    context.beginPath();
    context.moveTo(0, h / 2);
    context.lineTo(w, h / 2);
    if (!data.tasks[taskIndex].free) {
      context.moveTo(w / 2, 0);
      context.lineTo(w / 2, h);
    }
    context.stroke();
    context.restore();
  }

  /* 点は書く枠の高さを 1 とした値なので、どの大きさの canvas にも描ける */
  function drawStroke(target, targetContext, stroke, count) {
    var h = target.height,
      points = stroke.points,
      last = count === undefined ? points.length : count;
    if (!last) return;
    targetContext.save();
    targetContext.strokeStyle = colorOf('--on-surface');
    targetContext.fillStyle = targetContext.strokeStyle;
    targetContext.lineWidth = LINE_WIDTH * h;
    targetContext.lineCap = 'round';
    targetContext.lineJoin = 'round';
    if (last === 1) {
      targetContext.beginPath();
      targetContext.arc(points[0].x * h, points[0].y * h, (LINE_WIDTH * h) / 2, 0, Math.PI * 2);
      targetContext.fill();
    } else {
      targetContext.beginPath();
      targetContext.moveTo(points[0].x * h, points[0].y * h);
      for (var i = 1; i < last; i++) targetContext.lineTo(points[i].x * h, points[i].y * h);
      targetContext.stroke();
    }
    targetContext.restore();
  }

  function redrawPad() {
    sizeCanvas(canvas);
    drawGuides();
    strokes.forEach(function (s) {
      drawStroke(canvas, context, s);
    });
    if (activeStroke) drawStroke(canvas, context, activeStroke);
  }

  function pointOf(event) {
    var rect = canvas.getBoundingClientRect();
    return {
      x: (event.clientX - rect.left) / rect.height,
      y: (event.clientY - rect.top) / rect.height,
      t: event.timeStamp,
      p: event.pressure,
    };
  }

  canvas.addEventListener('pointerdown', function (event) {
    /* ペンで書いている間の手のひら(タッチ)と、2本目の指は無視する */
    if (activeStroke || (event.pointerType === 'touch' && penDown)) return;
    event.preventDefault();
    canvas.setPointerCapture(event.pointerId);
    if (event.pointerType === 'pen') penDown = true;
    activeStroke = { id: event.pointerId, type: event.pointerType, points: [pointOf(event)] };
    drawStroke(canvas, context, activeStroke);
  });

  canvas.addEventListener('pointermove', function (event) {
    if (!activeStroke || event.pointerId !== activeStroke.id) return;
    var events = event.getCoalescedEvents ? event.getCoalescedEvents() : [];
    (events.length ? events : [event]).forEach(function (e) {
      activeStroke.points.push(pointOf(e));
    });
    redrawPad();
  });

  function finishStroke(event) {
    if (!activeStroke || event.pointerId !== activeStroke.id) return;
    if (event.pointerType === 'pen') penDown = false;
    strokes.push({ type: activeStroke.type, points: activeStroke.points });
    activeStroke = null;
    redrawPad();
    $('clearBtn').disabled = $('nextBtn').disabled = false;
  }
  canvas.addEventListener('pointerup', finishStroke);
  canvas.addEventListener('pointercancel', finishStroke);

  /* ---- お題 ---- */

  function showTask(index) {
    taskIndex = index;
    var task = data.tasks[index];
    strokes = [];
    activeStroke = null;
    $('progressText').textContent = index + 1 + ' / ' + data.tasks.length;
    $('taskTitle').textContent = textOf(task.label);
    $('taskHint').textContent = textOf(task.hint);
    pad.classList.toggle('wide', !!task.free);
    $('clearBtn').disabled = $('nextBtn').disabled = true;
    $('nextBtn').textContent = index === data.tasks.length - 1 ? '結果を見る' : '次へ';
    show('taskScreen');
    redrawPad();
  }

  function finishTask() {
    var task = data.tasks[taskIndex],
      first = strokes[0].points[0],
      lastStroke = strokes[strokes.length - 1].points,
      seconds = (lastStroke[lastStroke.length - 1].t - first.t) / 1000;
    written.push({ task: task, strokes: strokes });
    log(
      'お題を書き終えました(' +
        (task.free ? '名前' : labelOf(task)) +
        ' / ' +
        strokes.length +
        '画 / ' +
        seconds.toFixed(1) +
        '秒)',
    );
    if (taskIndex < data.tasks.length - 1) showTask(taskIndex + 1);
    else showResult();
  }

  /* ---- 結果 ---- */

  var REASONS = {
    'stroke-count': '画数が手本と違うため測れません',
    shape: '形が手本と大きく違うため測れません',
    'shape-none': 'お題の字の形を読み取れなかったため測れません',
    'no-pressure': '筆圧を測れるペンで書いた時だけ測れます',
    'one-character': '名前が1字に見えるため測れません',
    'too-few': '線が少ないため測れません',
  };

  function formatOf(item, entry) {
    var text = textOf(item.format) || '{value}';
    return text
      .replace('{value}', entry.value.toFixed(item.digits || 0))
      .replace(
        '{detail}',
        isFinite(entry.detail) ? entry.detail.toFixed(item.detailDigits || 0) : '—',
      );
  }

  function orderTextOf(entry) {
    return entry.list
      .map(function (o) {
        var label = labelOf(
          data.tasks.find(function (t) {
            return t.id === o.id;
          }),
        );
        if (!o.matched && o.reason === 'stroke-count')
          return say('{字}は画数が違う({書いた}画 / 手本{手本}画)', {
            字: label,
            書いた: o.written,
            手本: o.expected,
          });
        if (!o.matched) return say('{字}は形が手本と大きく違う', { 字: label });
        if (!o.differ.length) return say('{字}は手本どおり', { 字: label });
        return say('{字}は{画}画目が手本と違う', { 字: label, 画: o.differ.join('・') });
      })
      .join(' / ');
  }

  function itemElementOf(item, entry) {
    var details = document.createElement('details');
    details.className = 'item';
    var summary = document.createElement('summary');
    summary.dataset.log = item.name.ja;
    var head = document.createElement('div');
    head.className = 'item-head';
    var name = document.createElement('span');
    name.className = 'item-name';
    name.textContent = textOf(item.name);
    var value = document.createElement('span');
    value.className = 'item-value';
    if (item.id === 'order') value.textContent = orderTextOf(entry);
    else if (entry.value === null) {
      value.classList.add('absent');
      value.textContent = say(REASONS[entry.reason] || REASONS['too-few']);
    } else value.textContent = formatOf(item, entry);
    head.append(name, value);
    summary.append(head);
    if (entry.lean !== null && entry.lean !== undefined) {
      var bar = document.createElement('div');
      bar.className = 'lean';
      var mark = document.createElement('span');
      mark.className = 'lean-mark';
      mark.style.left = ((entry.lean + 1) / 2) * 100 + '%';
      bar.append(mark);
      var ends = document.createElement('div');
      ends.className = 'lean-ends';
      var low = document.createElement('span'),
        high = document.createElement('span');
      low.textContent = textOf(item.low);
      high.textContent = textOf(item.high);
      ends.append(low, high);
      summary.append(bar, ends);
    }
    var how = document.createElement('p');
    how.className = 'item-how';
    how.textContent = textOf(item.how);
    details.append(summary, how);
    return details;
  }

  function showResult() {
    var analyses = written.map(function (w) {
      return C.analyzeTask(w.task, w.strokes);
    });
    var summary = C.summarize(analyses, data),
      readings = C.readingsOf(summary, data);
    ['chart', 'expert'].forEach(function (group) {
      var box = $(group + 'Items');
      box.textContent = '';
      data.items
        .filter(function (item) {
          return item.group === group;
        })
        .forEach(function (item) {
          box.append(itemElementOf(item, summary[item.id]));
        });
    });

    var list = $('readingList');
    list.textContent = '';
    readings.forEach(function (r) {
      var item = data.items.find(function (i) {
        return i.id === r.item;
      });
      var reading = data.readings.find(function (x) {
        return x.item === r.item;
      });
      var li = document.createElement('li'),
        title = document.createElement('strong'),
        body = document.createElement('span');
      title.textContent = textOf(item.name);
      body.textContent = textOf(reading[r.side]);
      li.append(title, body);
      list.append(li);
    });
    if (!readings.length) {
      var none = document.createElement('li');
      none.textContent = '目立つ片寄りはありませんでした。バランスの取れた書き方と言えそうです。';
      list.append(none);
    }

    showReplays();
    show('resultScreen');
    var measured = data.items.filter(function (item) {
      return item.id !== 'order' && summary[item.id].value !== null;
    }).length;
    log(
      '結果を出しました(測れた項目 ' +
        measured +
        ' / ' +
        (data.items.length - 1) +
        ' / 診断 ' +
        readings.length +
        '件)',
    );
  }

  /* ---- 再生 ---- */

  var replayTimer = null;

  function showReplays() {
    var box = $('replayList');
    box.textContent = '';
    written.forEach(function (w) {
      var wrap = document.createElement('div');
      wrap.className = 'replay' + (w.task.free ? ' wide' : '');
      var target = document.createElement('canvas');
      target.setAttribute('aria-label', say('{字}の書いた様子', { 字: textOf(w.task.label) }));
      var button = document.createElement('button');
      button.type = 'button';
      button.className = 'chip';
      button.textContent = '再生';
      button.dataset.log = '再生(' + (w.task.free ? '名前' : labelOf(w.task)) + ')';
      button.addEventListener('click', function () {
        replay(target, w.strokes);
      });
      wrap.append(target, button);
      box.append(wrap);
    });
    /* 表示されて大きさが決まってから描く */
    requestAnimationFrame(function () {
      Array.prototype.forEach.call(box.querySelectorAll('canvas'), function (target, i) {
        drawAll(target, written[i].strokes);
      });
    });
  }

  function drawAll(target, list, upTo) {
    sizeCanvas(target);
    var targetContext = target.getContext('2d');
    targetContext.clearRect(0, 0, target.width, target.height);
    list.forEach(function (s) {
      drawStroke(target, targetContext, s, upTo ? upTo(s) : undefined);
    });
  }

  /* 記録した時刻どおりに描き直す。長くペンを離していた所は縮める */
  function replay(target, list) {
    if (replayTimer) cancelAnimationFrame(replayTimer);
    var origin = list[0].points[0].t,
      shift = 0,
      timeline = list.map(function (s, i) {
        if (i) {
          var prev = list[i - 1].points,
            gap = s.points[0].t - prev[prev.length - 1].t;
          if (gap > REPLAY_GAP_MS) shift += gap - REPLAY_GAP_MS;
        }
        return { stroke: s, shift: shift };
      });
    var begin = performance.now(),
      lastPoints = list[list.length - 1].points,
      total = lastPoints[lastPoints.length - 1].t - origin - shift;
    function frame(now) {
      var elapsed = now - begin;
      drawAll(target, list, function (s) {
        var entry = timeline.find(function (x) {
          return x.stroke === s;
        });
        var count = 0;
        while (count < s.points.length && s.points[count].t - origin - entry.shift <= elapsed)
          count++;
        return count;
      });
      if (elapsed < total) replayTimer = requestAnimationFrame(frame);
      else replayTimer = null;
    }
    replayTimer = requestAnimationFrame(frame);
  }

  /* ---- 操作 ---- */

  $('startBtn').addEventListener('click', function () {
    written = [];
    showTask(0);
  });
  $('clearBtn').addEventListener('click', function () {
    strokes = [];
    activeStroke = null;
    redrawPad();
    $('clearBtn').disabled = $('nextBtn').disabled = true;
  });
  $('nextBtn').addEventListener('click', finishTask);
  $('againBtn').addEventListener('click', function () {
    written = [];
    strokes = [];
    show('introScreen');
  });
  window.addEventListener('resize', function () {
    if (!$('taskScreen').hidden) redrawPad();
  });

  log.started.later();
  fetch('./handwriting-diagnosis-data.json')
    .then(function (response) {
      if (!response.ok) throw new Error('HTTP ' + response.status);
      return response.json();
    })
    .then(function (json) {
      data = json;
      $('statusText').textContent = '';
      $('statusText').hidden = true;
      $('startBtn').disabled = false;
      log.started('お題 ' + data.tasks.length + 'つ / 項目 ' + data.items.length);
    })
    .catch(function (e) {
      $('statusText').textContent =
        'お題のデータを読み込めませんでした。ページを読み込み直してください';
      log.error('お題のデータの読み込みでエラーが発生しました', e);
    });
})();
