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
  const settings = { color: '#454945', level: 'auto', sensor: true };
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

  /* 端末のセンサー。mode は off / asking(iPhone で許可がまだ)/ waiting(データ待ち)/ on。
     isInverted は端末が逆さか。砂時計は画面に固定したまま、画面の中身を 180 度回して、いつも人から見て正しい向きに置く */
  const sensor = {
    mode: 'off',
    isInverted: false,
    isShownInverted: false,
    isLying: false,
    roll: 0,
  };
  let wakeLock = null,
    isAwayPaused = false; // 画面が隠れて止まった時は、戻ったら自分で動き出す

  function loadSettings() {
    try {
      const saved = JSON.parse(localStorage.getItem(STORE) || '{}');
      if (/^#[0-9a-f]{6}$/.test(saved.color)) settings.color = saved.color;
      if (saved.sensor === false) settings.sensor = false;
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
    $('flipBtn').textContent = say(sensor.mode === 'asking' ? 'センサーを許可' : 'ひっくり返す');
    $('flipBtn').hidden = sensor.mode === 'on' && state !== 'paused';
    $('guideText').hidden = sensor.mode !== 'on' || state === 'paused';
    $('guideText').classList.toggle('is-quiet', state === 'running');
    showTime();
  }
  function setState(next) {
    state = next;
    worker.postMessage({ type: 'run', isRunning: state !== 'paused' && !flip.isMoving });
    keepAwake(state === 'running');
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
      placeContent();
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

  /* 端末が逆さになった時: 砂は端末の中の同じ場所のまま、計算の上下だけを入れ替える。画面の中身は、入れ替えた後の
     最初の粒が届いた時に一緒に回す(placeContent)ので、砂も器もその場で動かずにつながって見える */
  function invert() {
    sensor.isInverted = !sensor.isInverted;
    yaw = turnedYawOf(yaw);
    gravity.x = -gravity.x;
    gravity.y = -gravity.y;
    flip.number++;
    flip.isWaiting = true;
    elapsed = 0;
    worker.postMessage({ type: 'flip', axis: FLIP_AXIS, turn: flip.number });
    sendGravity();
    setState('running');
    log('端末を逆さにしました(' + level.count + '粒)');
  }
  /* 画面の中身を 180 度回した時に、支柱が同じ所に見える向き。計算は FLIP_AXIS のまわりに返すので、その差を埋める */
  function turnedYawOf(degrees) {
    return wrapDegrees(-24 - degrees);
  }
  function wrapDegrees(degrees) {
    return ((((degrees + 180) % 360) + 360) % 360) - 180;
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

  /* 画面から見た重力を、見る向きを変えた砂時計から見た向きに直して送る */
  function sendGravity() {
    const angle = (yaw * Math.PI) / 180,
      c = Math.cos(angle),
      s = Math.sin(angle);
    worker.postMessage({
      type: 'gravity',
      gravity: [c * gravity.x - s * gravity.z, gravity.y, s * gravity.x + c * gravity.z],
    });
  }
  function updateGravity(seconds) {
    const isOn = sensor.mode === 'on',
      sign = isOn && sensor.isInverted ? -1 : 1,
      add = performance.now() < jolt.until ? jolt : { x: 0, y: 0, z: 0 };
    let x = (target.x + add.x) * sign,
      y = (target.y + add.y) * sign,
      z = target.z + add.z;
    if (shake > 0) {
      shakePhase += seconds * 39;
      x += Math.sin(shakePhase) * shake * 1.8;
      y += Math.cos(shakePhase * 1.37) * shake * 1.4;
      z += Math.sin(shakePhase * 1.21) * shake * 0.75;
      shake = Math.max(0, shake - seconds * 1.5);
    }
    /* つまみで傾ける時は、砂が落ち続ける範囲に抑える。センサーの時は、横に寝かせて止める所まで許す */
    const sideways = Math.hypot(x, z),
      most = isOn ? 1 : 0.32,
      scale = sideways > most ? most / sideways : 1,
      blend = 1 - Math.exp(-seconds * 15),
      next = [x * scale, clamp(y, isOn ? -0.2 : 0.9, 1.15), z * scale];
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
    sendGravity();
  }

  /* 端末の向きを見て、逆さになったら砂を返し、傾きに合わせて光と見下ろす角度を変える */
  function followDevice() {
    const sign = sensor.isInverted ? -1 : 1,
      x = target.x * sign,
      y = target.y * sign;
    if (y < -0.17 && !flip.isMoving && !flip.isWaiting && state !== 'loading' && state !== 'paused')
      return invert();
    sensor.isLying = y < 0.2;
    /* 20 度までの傾きは手の揺れとみなして無視し、そこから先は真横でちょうど 90 度になるように増やす */
    const degrees = (Math.atan2(x, y) * 180) / Math.PI,
      beyond = Math.min(90, (Math.max(0, Math.abs(degrees) - 20) * 90) / 70),
      roll = Math.round(beyond) * Math.sign(degrees);
    if (roll === sensor.roll || flip.isWaiting) return;
    sensor.roll = roll;
    renderer.setRoll(roll);
    lookedAt = performance.now();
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
      /* 横に寝かせている間は、本物と同じく砂が止まるので、時間も止める */
      if (sensor.mode !== 'on' || !sensor.isLying) elapsed += passed;
      showTime();
      watchSpeed(passed);
    }
    if (sensor.mode === 'on' && renderer) followDevice();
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
    yaw = wrapDegrees(yaw + byYaw);
    pitch = clamp(pitch + byPitch, -24, 24);
    if (renderer) renderer.setCamera(yaw, pitch);
    sendGravity();
    lookedAt = performance.now();
  }
  /* 画面の中身の向きを決める。センサーを使う時は、画面の自動回転を打ち消して砂時計を端末に固定し、端末が逆さなら 180 度回す */
  let contentTurn = 0;
  function placeContent() {
    const isOn = sensor.mode === 'on',
      screenTurn = isOn ? (screen.orientation && screen.orientation.angle) || 0 : 0;
    sensor.isShownInverted = isOn && sensor.isInverted;
    contentTurn = (sensor.isShownInverted ? 180 : 0) - screenTurn;
    const content = document.querySelector('.content');
    content.classList.toggle('is-fixed', isOn);
    content.classList.toggle('is-sideways', screenTurn % 180 !== 0);
    content.style.setProperty('--turn', contentTurn + 'deg');
    if (renderer) {
      renderer.setCamera(yaw, pitch);
      if (isOn) followDevice();
      else {
        sensor.roll = 0;
        renderer.setRoll(0);
      }
    }
    placeView();
  }
  /* 砂時計が、上のつまみと下の時間・ボタンに重ならないようにする。センサーを使う時は、180 度回しても位置が
     変わらないように上下を同じ幅にする */
  function placeView() {
    if (!renderer) return;
    const isBeside =
        sensor.mode !== 'on' &&
        matchMedia('(orientation: landscape) and (max-height: 600px)').matches,
      bottom = isBeside ? 8 : $('controls').offsetHeight + 4;
    renderer.setMargins(isBeside ? 8 : sensor.mode === 'on' ? bottom : 32, bottom);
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

  /* 端末の向き(画面の自動回転の前)での重力。画面が水平に近い(机に置いた)時は上下が決まらないので、直前の向きを保つ */
  function readOrientation(e) {
    if (!Number.isFinite(e.beta) || !Number.isFinite(e.gamma)) return;
    const b = (e.beta * Math.PI) / 180,
      g = (e.gamma * Math.PI) / 180,
      x = Math.cos(b) * Math.sin(g),
      y = Math.sin(b),
      size = Math.hypot(x, y);
    if (size > 0.35) {
      target.x = x / size;
      target.y = y / size;
    }
    target.z = 0;
    isTilting = true;
    if (sensor.mode === 'waiting') beginSensing();
  }
  function readMotion(e) {
    const a = e.acceleration;
    if (!a || !Number.isFinite(a.x) || !Number.isFinite(a.y)) return;
    const x = -a.x / 9.81,
      y = a.y / 9.81;
    /* 持ち替える時の小さな動きは数えず、はっきり振った時だけ砂を揺らす */
    if (Math.hypot(x, y) < 0.25) return;
    jolt.x = clamp(x, -1.2, 1.2) * 0.7;
    jolt.y = clamp(y, -1.2, 1.2) * 0.7;
    jolt.z = Number.isFinite(a.z) ? clamp(-a.z / 9.81, -1.2, 1.2) * 0.7 : 0;
    jolt.until = performance.now() + 180;
    isTilting = true;
  }
  function setSensorMode(mode) {
    sensor.mode = mode;
    $('sensorBtn').textContent = say(
      mode === 'on' ? 'センサーをオフ' : mode === 'asking' ? 'センサーを許可' : 'センサーをオン',
    );
    if (state !== 'loading') showState();
  }
  /* 最初のデータが届いたら、砂時計を端末に固定して使い始める */
  function beginSensing() {
    sensor.isInverted = false;
    setSensorMode('on');
    $('sensorText').textContent = say('端末を逆さにすると砂が落ち、横に寝かせると止まります。');
    placeContent();
    log('センサーを開始しました');
  }
  function stopSensor() {
    if (sensor.mode === 'off' || sensor.mode === 'asking') return false;
    window.removeEventListener('deviceorientation', readOrientation);
    window.removeEventListener('devicemotion', readMotion);
    if (sensor.isInverted) yaw = turnedYawOf(yaw);
    sensor.isInverted = sensor.isLying = false;
    setSensorMode('off');
    applyTilt();
    placeContent();
    return true;
  }
  /* 向きのデータを待ち始める。ms たっても届かなければ onTimeout を呼ぶ */
  function listenDevice(ms, onTimeout) {
    setSensorMode('waiting');
    window.addEventListener('deviceorientation', readOrientation);
    window.addEventListener('devicemotion', readMotion);
    setTimeout(() => {
      if (sensor.mode !== 'waiting') return;
      stopSensor();
      onTimeout();
    }, ms);
  }
  /* ボタンから: iPhone は押した流れの中でしか許可を求められないので、2つを同時に求める */
  async function startSensor() {
    const needSecure = Env.requireSecure('センサー');
    if (needSecure) {
      $('sensorText').textContent = needSecure;
      setSensorMode('off');
      return;
    }
    const allowed = await Promise.all([
      ToolKit.sensor.permit('orientation'),
      ToolKit.sensor.permit('motion'),
    ]);
    if (!allowed[0]) {
      $('sensorText').textContent = say(
        'センサーを使えません。ブラウザの設定で許可するか、「ひっくり返す」を使ってください。',
      );
      setSensorMode('off');
      return;
    }
    listenDevice(2500, () => {
      log.warn('傾き・方位センサーのデータが届きませんでした');
      $('sensorText').textContent = say(
        '傾きのデータが届きません。「ひっくり返す」を使ってください。',
      );
    });
  }
  /* 開いた時: スマホやタブレットなら、押さなくてもセンサーを使い始める。許可が要る端末(iPhone)では何も届かないので、
     その時だけ許可のボタンを出す。許可を求める関数の有無だけでは決めない(要らない Android の Chrome にもあるため) */
  function offerSensor() {
    if (!settings.sensor || !window.isSecureContext || !window.DeviceOrientationEvent) return;
    if (!matchMedia('(pointer: coarse)').matches) return;
    listenDevice(1000, () => {
      if (typeof DeviceOrientationEvent.requestPermission === 'function') setSensorMode('asking');
    });
  }

  /* 砂が落ちている間は、触らなくても画面が消えないようにする(対応する端末だけ) */
  function keepAwake(isOn) {
    if (!navigator.wakeLock) return;
    if (!isOn) {
      if (wakeLock)
        wakeLock.release().catch(() => log.debug('画面を消さない設定を解けませんでした'));
      wakeLock = null;
      return;
    }
    if (wakeLock || document.hidden) return;
    navigator.wakeLock.request('screen').then(
      (lock) => {
        if (state !== 'running') return void lock.release();
        wakeLock = lock;
        lock.addEventListener('release', () => (wakeLock = null));
      },
      (e) => log.debug('画面を消さない設定にできませんでした: ' + e.message),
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
      /* 画面の中身を回している時は、なぞった向きも合わせて回す */
      const angle = (-contentTurn * Math.PI) / 180,
        c = Math.cos(angle),
        sn = Math.sin(angle);
      turnView((dx * c - dy * sn) * 0.6, (dx * sn + dy * c) * 0.3);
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
    const resizes = new ResizeObserver(placeView);
    resizes.observe(canvas);
    resizes.observe($('controls'));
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
    $('flipBtn').addEventListener('click', () => {
      if (sensor.mode === 'asking') startSensor();
      else startFlip();
    });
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
        if (stopSensor()) log('センサーを停止しました(つまみで傾けたため)');
        applyTilt();
      });
    });
    $('sensorBtn').addEventListener('click', () => {
      settings.sensor = sensor.mode === 'off' || sensor.mode === 'asking';
      saveSettings();
      if (!settings.sensor) {
        stopSensor();
        log('センサーを停止しました');
      } else startSensor();
    });
    if (screen.orientation && screen.orientation.addEventListener)
      screen.orientation.addEventListener('change', placeContent);
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        isAwayPaused = state === 'running';
        pause('画面が隠れたため');
      } else if (isAwayPaused) {
        isAwayPaused = false;
        resume();
      }
    });
    ToolKit.addCleanup(stopSensor, 'センサー');
  }

  function openRenderer() {
    renderer = window.HourglassRenderer.createRenderer(canvas, parts, PAGE_COLOR);
    if (!renderer) return false;
    placeContent();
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
    offerSensor();
    requestAnimationFrame(tick);
    log.started('三角形 ' + renderer.trianglesOf() + '枚');
  }
  open();
})();
