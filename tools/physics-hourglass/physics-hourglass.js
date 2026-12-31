/* 物理演算の砂時計の画面の動き。計算は HourglassCore、描画は HourglassRenderer、共通の log・Env・ToolKit を使う */
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const say = (text, values) => (window.I18n ? I18n.say(text, values) : fillText(text, values));
  const Core = window.HourglassCore;
  const STORE = 'physics-hourglass';
  const COLORS = ['#d5a363', '#e7e5db', '#454945', '#65b5d9', '#65ae8e', '#d77ca9', '#a691e4'];
  const MAX_TILT = 20;
  const SLOW_FRAMES = 26; // 1秒に描ける回数がこれを下回ったら、描く細かさを落とす

  function fillText(text, values) {
    return text.replace(/\{([^}]+)\}/g, (match, key) =>
      values && key in values ? values[key] : match,
    );
  }
  const clamp = (value, low, high) => Math.max(low, Math.min(high, value));

  const canvas = $('view');
  let parts = null,
    renderer = null,
    simulation = null;
  let state = 'ready'; // ready(始める前)/ running / paused / finished
  let settings = { color: '#454945', count: Core.DEFAULT_COUNT };
  let sandColor = new Float32Array(3);
  let yaw = 6,
    pitch = -10,
    needsDraw = true;
  let elapsed = 0,
    waiting = 0,
    lastTime = 0;
  let frames = 0,
    frameSeconds = 0,
    nextReadout = 0;

  /* 重力の向き。target へなめらかに近づける。横向きの成分は 0.32 までにして、砂がいつも下の器へ落ちるようにする */
  const gravity = { x: 0, y: 1, z: 0 },
    target = { x: 0, y: 1, z: 0 },
    jolt = { x: 0, y: 0, z: 0, until: 0 };
  let shake = 0,
    shakePhase = 0;

  function loadSettings() {
    try {
      const saved = JSON.parse(localStorage.getItem(STORE) || '{}');
      if (/^#[0-9a-f]{6}$/.test(saved.color)) settings.color = saved.color;
      if (Number.isFinite(saved.count))
        settings.count = clamp(Math.round(saved.count), Core.MIN_COUNT, Core.MAX_COUNT);
    } catch (e) {
      log.warn('設定を読めませんでした', e);
    }
  }
  function saveSettings() {
    try {
      localStorage.setItem(STORE, JSON.stringify(settings));
    } catch (e) {
      log.warn('設定の保存に失敗しました', e);
    }
  }

  function timeTextOf(seconds) {
    const whole = Math.floor(Math.max(0, seconds));
    return (
      String(Math.floor(whole / 60)).padStart(2, '0') + ':' + String(whole % 60).padStart(2, '0')
    );
  }
  function numberTextOf(value) {
    return value.toLocaleString(window.I18n && I18n.language === 'en' ? 'en-US' : 'ja-JP');
  }

  function showReadout() {
    const released = simulation.releasedOf(),
      seconds = simulation.secondsOf();
    $('timeText').textContent = timeTextOf(elapsed);
    $('expectText').textContent = say('目安 約{時間}', {
      時間: timeTextOf(Core.expectedSecondsOf(simulation.count)),
    });
    $('progress').max = simulation.count;
    $('progress').value = released;
    $('releasedText').textContent = say('{落下} / {全部} 粒', {
      落下: numberTextOf(released),
      全部: numberTextOf(simulation.count),
    });
    $('flowText').textContent =
      seconds > 2 ? say('{数} 粒/秒', { 数: (released / seconds).toFixed(1) }) : '—';
  }
  function showState() {
    $('startBtn').textContent = say(
      { ready: '開始', running: '一時停止', paused: '再開', finished: 'もう一度' }[state],
    );
    $('statusText').textContent = say(
      {
        ready: '開始を押すと、砂が落ち始めます',
        running: '砂の動きを計算しています',
        paused: '止めています',
        finished: '全部落ちました',
      }[state],
    );
    $('shakeBtn').disabled = state !== 'running';
    showReadout();
  }

  function reset() {
    simulation = Core.createSimulation(settings.count);
    state = 'ready';
    elapsed = waiting = shake = 0;
    needsDraw = true;
    showState();
  }
  function start() {
    state = 'running';
    waiting = 0;
    lastTime = performance.now();
    frames = frameSeconds = 0;
    showState();
  }
  function pause(reason) {
    if (state !== 'running') return;
    state = 'paused';
    showState();
    log(
      '止めました(' +
        (reason ? reason + ' / ' : '') +
        timeTextOf(elapsed) +
        ' / ' +
        simulation.releasedOf() +
        '粒)',
    );
  }

  function updateGravity(seconds) {
    const now = performance.now(),
      add = now < jolt.until ? jolt : { x: 0, y: 0, z: 0 };
    let x = target.x + add.x,
      y = target.y + add.y,
      z = target.z + add.z;
    if (shake > 0) {
      shakePhase += seconds * 39;
      x += Math.sin(shakePhase) * shake * 1.8;
      y += Math.cos(shakePhase * 1.37) * shake * 1.4;
      z += Math.sin(shakePhase * 1.21) * shake * 0.75;
      shake = Math.max(0, shake - seconds * 1.5);
    }
    const sideways = Math.hypot(x, z),
      scale = sideways > 0.32 ? 0.32 / sideways : 1,
      blend = 1 - Math.exp(-seconds * 15);
    gravity.x += (x * scale - gravity.x) * blend;
    gravity.z += (z * scale - gravity.z) * blend;
    gravity.y += (clamp(y, 0.9, 1.15) - gravity.y) * blend;
  }

  /* 描ける回数を1秒半ごとに見て、足りなければ細かさを落とす(戻すことはしない。行き来して見た目がちらつくため) */
  function watchSpeed(seconds) {
    // 1回が 0.5 秒を超えるのは、ブラウザが裏のページを間引いている時。端末の遅さと数えない
    if (seconds > 0.5) {
      frames = frameSeconds = 0;
      return;
    }
    frames++;
    frameSeconds += seconds;
    if (frameSeconds < 1.5) return;
    const speed = frames / frameSeconds;
    frames = frameSeconds = 0;
    if (speed < SLOW_FRAMES && renderer.lowerQuality())
      log(
        '描く細かさを下げました(段 ' + renderer.levelOf() + ' / 毎秒 ' + speed.toFixed(0) + '回)',
      );
  }

  function tick(now) {
    requestAnimationFrame(tick);
    if (state === 'running') {
      const passed = Math.max(0, (now - lastTime) / 1000),
        seconds = Math.min(0.1, passed);
      elapsed += passed;
      waiting += seconds;
      updateGravity(seconds);
      for (let i = 0; i < 2 && waiting >= Core.STEP_SECONDS; i++) {
        simulation.step(gravity.x, gravity.y, gravity.z);
        waiting -= Core.STEP_SECONDS;
        needsDraw = true;
      }
      if (waiting >= Core.STEP_SECONDS * 2) waiting = Core.STEP_SECONDS;
      if (simulation.isFinished()) {
        state = 'finished';
        showState();
        log('全部落ちました(' + timeTextOf(elapsed) + ' / ' + simulation.count + '粒)');
        ToolKit.vibrate(200);
      } else if (now > nextReadout) {
        nextReadout = now + 250;
        showReadout();
      }
      watchSpeed(passed);
    }
    lastTime = now;
    if (needsDraw && renderer) {
      needsDraw = false;
      renderer.render(simulation, sandColor, $('carrierCheck').checked);
    }
  }

  function setColor(color) {
    settings.color = color;
    for (let i = 0; i < 3; i++)
      sandColor[i] = parseInt(color.slice(1 + i * 2, 3 + i * 2), 16) / 255;
    $('colorInput').value = color;
    document.querySelectorAll('[data-color]').forEach((button) => {
      button.setAttribute('aria-pressed', String(button.dataset.color === color));
    });
    needsDraw = true;
  }

  function turn(byYaw, byPitch) {
    yaw = ((((yaw + byYaw + 180) % 360) + 360) % 360) - 180;
    pitch = clamp(pitch + byPitch, -24, 24);
    if (renderer) renderer.setCamera(yaw, pitch);
    needsDraw = true;
  }

  /* 手での傾き(左右・前後の度)を重力の向きに直す */
  function applyTilt() {
    const side = (+$('tiltSideRange').value * Math.PI) / 180,
      depth = (+$('tiltDepthRange').value * Math.PI) / 180;
    target.x = Math.sin(side);
    target.z = Math.sin(depth);
    target.y = Math.cos(side) * Math.cos(depth);
    $('tiltSideText').textContent = $('tiltSideRange').value + '°';
    $('tiltDepthText').textContent = $('tiltDepthRange').value + '°';
  }

  /* 端末のセンサー: 傾きは重力の向き、動きは振った時の揺れにする */
  let isSensing = false,
    hasSample = false;
  function screenVectorOf(x, y) {
    const angle = (((screen.orientation && screen.orientation.angle) || 0) * Math.PI) / 180;
    return [x * Math.cos(angle) + y * Math.sin(angle), -x * Math.sin(angle) + y * Math.cos(angle)];
  }
  function readOrientation(e) {
    if (!Number.isFinite(e.beta) || !Number.isFinite(e.gamma)) return;
    const b = (e.beta * Math.PI) / 180,
      g = (e.gamma * Math.PI) / 180;
    [target.x, target.y] = screenVectorOf(Math.cos(b) * Math.sin(g), Math.sin(b));
    target.z = -Math.cos(b) * Math.cos(g);
    hasSample = true;
  }
  function readMotion(e) {
    const a = e.acceleration;
    if (!a || !Number.isFinite(a.x) || !Number.isFinite(a.y)) return;
    const [x, y] = screenVectorOf(-a.x / 9.81, a.y / 9.81);
    jolt.x = clamp(x, -1.2, 1.2) * 0.7;
    jolt.y = clamp(y, -1.2, 1.2) * 0.7;
    jolt.z = Number.isFinite(a.z) ? clamp(-a.z / 9.81, -1.2, 1.2) * 0.7 : 0;
    jolt.until = performance.now() + 180;
  }
  function stopSensor() {
    if (!isSensing) return false;
    isSensing = false;
    window.removeEventListener('deviceorientation', readOrientation);
    window.removeEventListener('devicemotion', readMotion);
    $('sensorBtn').textContent = say('センサーをオン');
    $('sensorText').textContent = say('手で傾きを決めています。');
    applyTilt();
    return true;
  }
  async function startSensor() {
    const needSecure = Env.requireSecure('センサー');
    if (needSecure) {
      $('sensorText').textContent = needSecure;
      return;
    }
    /* iPhone は押した流れの中でしか許可を求められないので、2つを同時に求める */
    const allowed = await Promise.all([
      ToolKit.sensor.permit('orientation'),
      ToolKit.sensor.permit('motion'),
    ]);
    if (!allowed[0]) {
      $('sensorText').textContent = say(
        'センサーを使えません。ブラウザの設定で許可するか、下のつまみで傾けてください。',
      );
      return;
    }
    isSensing = true;
    hasSample = false;
    window.addEventListener('deviceorientation', readOrientation);
    if (allowed[1]) window.addEventListener('devicemotion', readMotion);
    $('sensorBtn').textContent = say('センサーをオフ');
    $('sensorText').textContent = say('端末の傾きと揺れが、砂に伝わります。');
    log('センサーを開始しました');
    ToolKit.sensor.watchData(
      2500,
      () => hasSample || !isSensing,
      () => {
        stopSensor();
        $('sensorText').textContent = say('傾きのデータが届きません。下のつまみで傾けてください。');
      },
      '傾き・方位センサー',
    );
  }

  function connectControls() {
    $('startBtn').addEventListener('click', () => {
      if (state === 'running') return pause();
      if (state === 'finished') reset();
      const isFirst = state === 'ready';
      start();
      log(isFirst ? '砂を落とし始めました(' + simulation.count + '粒)' : '再開しました');
    });
    $('resetBtn').addEventListener('click', reset);
    $('shakeBtn').addEventListener('click', () => {
      shake = 1;
      shakePhase = 0;
    });

    COLORS.forEach((color, i) => {
      const button = document.querySelectorAll('[data-color]')[i];
      button.dataset.color = color;
      button.style.setProperty('--swatch', color);
      button.addEventListener('click', () => {
        setColor(color);
        saveSettings();
      });
    });
    $('colorInput').addEventListener('input', () => setColor($('colorInput').value));
    $('colorInput').addEventListener('change', saveSettings);

    const countRange = $('countRange');
    countRange.min = Core.MIN_COUNT;
    countRange.max = Core.MAX_COUNT;
    countRange.value = settings.count;
    function showCount() {
      $('countText').textContent = say('{数} 粒(約{時間})', {
        数: numberTextOf(+countRange.value),
        時間: timeTextOf(Core.expectedSecondsOf(+countRange.value)),
      });
    }
    showCount();
    countRange.addEventListener('input', showCount);
    countRange.addEventListener('change', () => {
      settings.count = +countRange.value;
      saveSettings();
      reset();
    });
    document.addEventListener('i18n-ready', () => {
      showCount();
      showState();
    });

    $('carrierCheck').addEventListener('change', () => (needsDraw = true));
    ['tiltSideRange', 'tiltDepthRange'].forEach((id) => {
      $(id).min = -MAX_TILT;
      $(id).max = MAX_TILT;
      $(id).addEventListener('input', () => {
        stopSensor();
        applyTilt();
      });
    });
    $('sensorBtn').addEventListener('click', () => {
      if (stopSensor()) log('センサーを停止しました');
      else startSensor();
    });

    let drag = null;
    canvas.addEventListener('pointerdown', (e) => {
      drag = { id: e.pointerId, x: e.clientX, y: e.clientY };
      canvas.setPointerCapture(e.pointerId);
    });
    canvas.addEventListener('pointermove', (e) => {
      if (!drag || drag.id !== e.pointerId) return;
      turn((e.clientX - drag.x) * 0.8, (e.clientY - drag.y) * 0.35);
      drag.x = e.clientX;
      drag.y = e.clientY;
    });
    ['pointerup', 'pointercancel', 'lostpointercapture'].forEach((name) =>
      canvas.addEventListener(name, () => (drag = null)),
    );
    canvas.addEventListener('keydown', (e) => {
      const move = { ArrowLeft: [-6, 0], ArrowRight: [6, 0], ArrowUp: [0, -3], ArrowDown: [0, 3] }[
        e.key
      ];
      if (!move) return;
      e.preventDefault();
      turn(...move);
    });
    new ResizeObserver(() => (needsDraw = true)).observe(canvas);
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) pause('画面が隠れたため');
    });
    canvas.addEventListener('webglcontextlost', (e) => {
      e.preventDefault();
      renderer = null;
      pause('描画の環境を失ったため');
      log.warn('描画の環境が失われました');
    });
    canvas.addEventListener('webglcontextrestored', () => {
      openRenderer();
      log('描画の環境が戻りました');
    });
    ToolKit.addCleanup(stopSensor, 'センサー');
  }

  function openRenderer() {
    renderer = window.HourglassRenderer.createRenderer(canvas, parts, Core.MAX_COUNT);
    if (renderer) renderer.setCamera(yaw, pitch);
    needsDraw = true;
    return !!renderer;
  }
  function showProblem(message) {
    $('problemText').textContent = message;
    $('problemText').hidden = false;
    $('startBtn').disabled = $('resetBtn').disabled = true;
    $('statusText').textContent = '';
  }

  async function open() {
    log.started.later();
    loadSettings();
    connectControls();
    setColor(settings.color);
    applyTilt();
    reset();
    try {
      const response = await fetch('./physics-hourglass-model.json');
      if (!response.ok) throw new Error('HTTP ' + response.status);
      parts = await response.json();
      if (!openRenderer()) {
        showProblem(
          say(
            'このブラウザでは WebGL2 が使えないため、砂時計を表示できません。新しいブラウザで開いてください。',
          ),
        );
        log.warn('WebGL2 を使えませんでした');
        return;
      }
    } catch (e) {
      showProblem(say('砂時計を表示できませんでした。ページを読み込み直してください。'));
      log.error('砂時計の準備でエラーが発生しました', e);
      return;
    }
    requestAnimationFrame(tick);
    log.started(settings.count + '粒 / 三角形 ' + renderer.trianglesOf() + '枚');
  }
  open();
})();
