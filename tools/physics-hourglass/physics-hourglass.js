/* 砂時計の画面の動き。計算は physics-hourglass-worker.js、描画は HourglassRenderer、共通の log・Env・ToolKit を使う */
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const say = (text, values) => (window.I18n ? I18n.say(text, values) : fillText(text, values));
  const { LEVELS } = window.HourglassCore;
  const STORE = 'physics-hourglass';
  const COLORS = ['#d5a363', '#e7e5db', '#454945', '#65b5d9', '#65ae8e', '#d77ca9', '#a691e4'];
  const PAGE_COLOR = [204 / 255, 196 / 255, 181 / 255]; // css の --stand と同じ色
  const MAX_TILT = 20;
  const SLOW_FRAMES = 26; // 1秒に描ける回数がこれを下回ったら、描く細かさを落とす
  /* ひっくり返す軸の向き。支柱3本が、ひっくり返した後もちょうど元の並びに重なる向き */
  const FLIP_AXIS = (78 * Math.PI) / 180;
  const FLIP_MS = matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 1100;

  function fillText(text, values) {
    return text.replace(/\{([^}]+)\}/g, (match, key) =>
      values && key in values ? values[key] : match,
    );
  }
  const clamp = (value, low, high) => Math.max(low, Math.min(high, value));

  const canvas = $('view');
  let parts = null,
    renderer = null,
    worker = null;
  let state = 'loading'; // loading / resting(全部落ちている)/ running / paused
  const settings = { color: '#454945', level: 'auto' };
  const sandColor = new Float32Array(3);
  let level = LEVELS[0],
    particles = null,
    released = 0;
  let yaw = 6,
    pitch = -10,
    lookedAt = 0,
    needsDraw = true;
  let elapsed = 0,
    lastTime = 0;
  let frames = 0,
    frameSeconds = 0;

  /* ひっくり返す動き。number は何回目か(Worker から届く粒が、返す前の物か後の物かを見分ける)。
     bodyTurn は器の向き、sandTurn は砂を器と一緒に回して見せる量 */
  const flip = { number: 0, from: 0, isMoving: false, isWaiting: false, bodyTurn: 0, sandTurn: 0 };

  /* 重力の向き。target へなめらかに近づける。横向きの成分は 0.32 までにして、砂がいつも下の器へ落ちるようにする */
  const gravity = { x: 0, y: 1, z: 0 },
    target = { x: 0, y: 1, z: 0 },
    jolt = { x: 0, y: 0, z: 0, until: 0 };
  let shake = 0,
    shakePhase = 0,
    isTilting = false;

  function loadSettings() {
    try {
      const saved = JSON.parse(localStorage.getItem(STORE) || '{}');
      if (/^#[0-9a-f]{6}$/.test(saved.color)) settings.color = saved.color;
      if (LEVELS.some((l) => l.name === saved.level)) settings.level = saved.level;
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
  function showTime() {
    const text = timeTextOf(elapsed);
    if ($('timeText').textContent !== text) $('timeText').textContent = text;
    if (!$('settings').hidden)
      $('releasedText').textContent = say('落ちた粒: {落下} / {全部}', {
        落下: numberTextOf(released),
        全部: numberTextOf(level.count),
      });
  }
  function showState() {
    $('pauseBtn').textContent = say(state === 'paused' ? '再開' : '時間を止める');
    $('pauseBtn').disabled = state !== 'running' && state !== 'paused';
    $('shakeBtn').disabled = state === 'paused' || state === 'loading';
    showTime();
  }
  function setState(next) {
    state = next;
    worker.postMessage({ type: 'run', isRunning: state !== 'paused' && !flip.isMoving });
    showState();
  }

  function createSand() {
    state = 'loading';
    elapsed = released = 0;
    flip.isMoving = flip.isWaiting = false;
    flip.sandTurn = 0;
    flip.number++;
    const index = LEVELS.findIndex((l) => l.name === settings.level);
    worker.postMessage({
      type: 'create',
      level: index < 0 ? null : index,
      turn: flip.number,
    });
  }
  function readWorker({ data }) {
    if (data.type === 'created') {
      level = LEVELS[data.level];
      particles = null;
      $('levelText').textContent = say(
        '今は {数}粒で計算しています。変えると、砂は下にたまった状態に戻ります。',
        {
          数: numberTextOf(level.count),
        },
      );
      log(
        '砂を用意しました(' +
          level.count +
          '粒 / ' +
          (settings.level === 'auto' ? '自動' : '指定') +
          ')',
      );
      setState('resting');
      return;
    }
    if (data.turn !== flip.number || flip.isMoving || data.particles.length !== level.count * 4) {
      worker.postMessage({ type: 'free', particles: data.particles }, [data.particles.buffer]);
      return;
    }
    if (particles) worker.postMessage({ type: 'free', particles }, [particles.buffer]);
    particles = data.particles;
    released = data.released;
    if (flip.isWaiting) {
      flip.isWaiting = false;
      flip.sandTurn = 0;
    }
    needsDraw = true;
    if (state === 'running' && data.isDone) {
      setState('resting');
      log('全部落ちました(' + timeTextOf(elapsed) + ' / ' + level.count + '粒)');
      ToolKit.vibrate(200);
    }
  }

  /* ひっくり返す: 計算を止め、器と砂を一緒に半回転させて見せてから、粒の上下を入れ替えて再び進める */
  function startFlip() {
    if (state === 'loading' || flip.isMoving || flip.isWaiting || !renderer) return;
    flip.isMoving = true;
    flip.number++;
    flip.from = performance.now();
    flip.start = flip.bodyTurn;
    elapsed = 0;
    setState('running');
  }
  function moveFlip(now) {
    const t = FLIP_MS ? clamp((now - flip.from) / FLIP_MS, 0, 1) : 1,
      eased = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(2 - 2 * t, 3) / 2;
    flip.sandTurn = Math.PI * eased;
    flip.bodyTurn = flip.start + flip.sandTurn;
    needsDraw = true;
    if (t < 1) return;
    flip.bodyTurn = flip.start ? 0 : Math.PI;
    flip.isMoving = false;
    flip.isWaiting = true;
    elapsed = 0;
    lookedAt = now;
    worker.postMessage({ type: 'flip', axis: FLIP_AXIS, turn: flip.number });
    setState('running');
    log('ひっくり返しました(' + level.count + '粒)');
  }

  function pause(reason) {
    if (state !== 'running') return;
    setState('paused');
    log('止めました(' + (reason ? reason + ' / ' : '') + timeTextOf(elapsed) + ')');
  }
  function resume() {
    if (state !== 'paused') return;
    setState('running');
    log('再開しました(' + timeTextOf(elapsed) + ')');
  }

  function updateGravity(seconds) {
    const add = performance.now() < jolt.until ? jolt : { x: 0, y: 0, z: 0 };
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
      blend = 1 - Math.exp(-seconds * 15),
      next = [x * scale, clamp(y, 0.9, 1.15), z * scale];
    const change = Math.max(
      Math.abs(next[0] - gravity.x),
      Math.abs(next[1] - gravity.y),
      Math.abs(next[2] - gravity.z),
    );
    if (change < 0.004) {
      isTilting = shake > 0;
      return;
    }
    gravity.x += (next[0] - gravity.x) * blend;
    gravity.y += (next[1] - gravity.y) * blend;
    gravity.z += (next[2] - gravity.z) * blend;
    worker.postMessage({ type: 'gravity', gravity: [gravity.x, gravity.y, gravity.z] });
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
    const passed = Math.max(0, (now - lastTime) / 1000);
    lastTime = now;
    if (!worker || state === 'loading') return;
    if (flip.isMoving) moveFlip(now);
    else if (state === 'running') {
      elapsed += passed;
      showTime();
      watchSpeed(passed);
    }
    if (isTilting && state !== 'paused') updateGravity(Math.min(0.1, passed));
    const isMoving = flip.isMoving || now - lookedAt < 120;
    if (!renderer || (!needsDraw && !isMoving)) return;
    needsDraw = isMoving;
    renderer.render({
      particles,
      color: sandColor,
      grains: $('carrierCheck').checked ? 1 : level.grains,
      axis: FLIP_AXIS,
      bodyTurn: flip.bodyTurn,
      sandTurn: flip.sandTurn,
      isMoving,
    });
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

  function turnView(byYaw, byPitch) {
    yaw = ((((yaw + byYaw + 180) % 360) + 360) % 360) - 180;
    pitch = clamp(pitch + byPitch, -24, 24);
    if (renderer) renderer.setCamera(yaw, pitch);
    lookedAt = performance.now();
  }
  /* 砂時計が、上のつまみと下の時間・ボタンに重ならないようにする */
  function placeView() {
    if (!renderer) return;
    const isBeside = matchMedia('(orientation: landscape) and (max-height: 600px)').matches;
    renderer.setMargins(isBeside ? 8 : 32, isBeside ? 8 : $('controls').offsetHeight + 4);
    needsDraw = true;
  }

  /* 手での傾き(左右・前後の度)を重力の向きに直す */
  function applyTilt() {
    const side = (+$('tiltSideRange').value * Math.PI) / 180,
      depth = (+$('tiltDepthRange').value * Math.PI) / 180;
    target.x = Math.sin(side);
    target.z = Math.sin(depth);
    target.y = Math.cos(side) * Math.cos(depth);
    isTilting = true;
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
    hasSample = isTilting = true;
  }
  function readMotion(e) {
    const a = e.acceleration;
    if (!a || !Number.isFinite(a.x) || !Number.isFinite(a.y)) return;
    const [x, y] = screenVectorOf(-a.x / 9.81, a.y / 9.81);
    jolt.x = clamp(x, -1.2, 1.2) * 0.7;
    jolt.y = clamp(y, -1.2, 1.2) * 0.7;
    jolt.z = Number.isFinite(a.z) ? clamp(-a.z / 9.81, -1.2, 1.2) * 0.7 : 0;
    jolt.until = performance.now() + 180;
    isTilting = true;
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
    $('sensorText').textContent = say('端末の傾きと揺れが、砂に伝わっています。');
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

  /* 砂時計を押すとひっくり返り、なぞると見る向きが変わる */
  function connectView() {
    let drag = null;
    canvas.addEventListener('pointerdown', (e) => {
      if (drag) return;
      drag = { id: e.pointerId, x: e.clientX, y: e.clientY, far: 0 };
      canvas.setPointerCapture(e.pointerId);
    });
    canvas.addEventListener('pointermove', (e) => {
      if (!drag || drag.id !== e.pointerId) return;
      const dx = e.clientX - drag.x,
        dy = e.clientY - drag.y;
      drag.far += Math.abs(dx) + Math.abs(dy);
      if (drag.far < 8) return;
      turnView(dx * 0.6, dy * 0.3);
      drag.x = e.clientX;
      drag.y = e.clientY;
    });
    canvas.addEventListener('pointerup', (e) => {
      if (!drag || drag.id !== e.pointerId) return;
      if (drag.far < 8) {
        log('砂時計をタップしました');
        startFlip();
      }
      drag = null;
    });
    canvas.addEventListener('pointercancel', () => (drag = null));
    canvas.addEventListener('keydown', (e) => {
      const move = { ArrowLeft: [-6, 0], ArrowRight: [6, 0], ArrowUp: [0, -3], ArrowDown: [0, 3] }[
        e.key
      ];
      if (!move) return;
      e.preventDefault();
      turnView(...move);
    });
    new ResizeObserver(placeView).observe(canvas);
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
  }

  function connectControls() {
    $('flipBtn').addEventListener('click', startFlip);
    $('pauseBtn').addEventListener('click', () => (state === 'paused' ? resume() : pause()));
    $('shakeBtn').addEventListener('click', () => {
      shake = 1;
      shakePhase = 0;
      isTilting = true;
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

    $('levelSelect').value = settings.level;
    $('levelSelect').addEventListener('change', () => {
      settings.level = $('levelSelect').value;
      saveSettings();
      createSand();
    });
    $('setBtn').addEventListener('click', showTime);
    document.addEventListener('i18n-ready', showState);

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

    document.addEventListener('visibilitychange', () => {
      if (document.hidden) pause('画面が隠れたため');
    });
    ToolKit.addCleanup(stopSensor, 'センサー');
  }

  function openRenderer() {
    renderer = window.HourglassRenderer.createRenderer(canvas, parts, PAGE_COLOR);
    if (!renderer) return false;
    renderer.setCamera(yaw, pitch);
    placeView();
    return true;
  }
  function showProblem(message) {
    $('problemText').textContent = message;
    $('problemText').hidden = false;
    $('flipBtn').disabled = true;
  }

  async function open() {
    log.started.later();
    loadSettings();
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
      worker = new Worker('./physics-hourglass-worker.js');
      worker.onmessage = readWorker;
      worker.onerror = (e) => {
        showProblem(say('砂時計を動かせませんでした。ページを読み込み直してください。'));
        log.error('砂の計算でエラーが発生しました', e.error || new Error(e.message));
      };
    } catch (e) {
      showProblem(say('砂時計を表示できませんでした。ページを読み込み直してください。'));
      log.error('砂時計の準備でエラーが発生しました', e);
      return;
    }
    connectView();
    connectControls();
    setColor(settings.color);
    showState();
    createSand();
    requestAnimationFrame(tick);
    log.started('三角形 ' + renderer.trianglesOf() + '枚');
  }
  open();
})();
