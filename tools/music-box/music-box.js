/* オルゴールの画面の動き。計算は MusicBoxCore、共通の log・Env・ToolKit を使う。
   紙の位置(position)は、櫛歯を通り過ぎた行の数。row 行の穴は position が row + 0.5 になった時に鳴る */
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const say = (text, values) => (window.I18n ? I18n.say(text, values) : log.format(text, values));
  const C = window.MusicBoxCore;
  const paper = $('paper'),
    crank = $('crank');
  const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
  const isCalm = matchMedia('(prefers-reduced-motion: reduce)').matches;

  const state = { card: null, position: 0 };
  let pendingRows = 0, // ハンドルが回したぶん。次の1コマで紙に渡す
    lastFrame = 0,
    isAsked = false;
  let hasCranked = false;

  /* ---- 音 ---- */
  const TONE_RATE = 44100; // 端末の周波数と違っても、鳴らす時に直される
  const sound = { context: null, output: null, buffers: [], playing: [], lastTimes: [] };
  sound.lastTimes = Array(C.TEETH).fill(null);

  /* 触れた時に呼ぶ。音は、画面に触れるまで出せない決まりのため */
  function wakeSound() {
    const Context = window.AudioContext || window.webkitAudioContext;
    if (!Context)
      return showProblem('このブラウザでは音を出せません。新しいブラウザで開いてください。');
    if (!sound.context) {
      try {
        sound.context = new Context({ latencyHint: 'interactive' });
      } catch (e) {
        log.error('音の用意に失敗しました', e);
        return showProblem('このブラウザでは音を出せません。新しいブラウザで開いてください。');
      }
      /* 木の箱の響き: 箱が鳴りやすい高さを少し持ち上げる。重なった時の音割れは圧縮で防ぐ */
      const body = sound.context.createBiquadFilter();
      body.type = 'peaking';
      body.frequency.value = 900;
      body.Q.value = 0.8;
      body.gain.value = 5;
      const limiter = sound.context.createDynamicsCompressor();
      sound.output = sound.context.createGain();
      sound.output.gain.value = 0.7;
      sound.output.connect(body).connect(limiter).connect(sound.context.destination);
      sound.context.onstatechange = showGuide;
    }
    if (sound.context.state !== 'running') sound.context.resume().catch(() => {});
  }
  const canSound = () => !!sound.context && sound.context.state === 'running';

  function bufferOf(tooth) {
    if (!sound.buffers[tooth]) {
      const tone = C.toneOf(tooth, TONE_RATE);
      const buffer = new AudioBuffer({ length: tone.length, sampleRate: TONE_RATE });
      buffer.copyToChannel(tone, 0);
      sound.buffers[tooth] = buffer;
    }
    return sound.buffers[tooth];
  }
  /* 波形は、開いた後の空いた時間に1つずつ用意しておく */
  function prepareTones(tooth) {
    if (tooth >= C.TEETH || !window.AudioBuffer) return;
    bufferOf(tooth);
    setTimeout(prepareTones, 0, tooth + 1);
  }

  /* 歯を1回弾く。time は音の時計の時刻。弾いてすぐの歯は鳴らない */
  function pluck(tooth, time) {
    if (!C.canPluck(sound.lastTimes[tooth], time)) return;
    sound.lastTimes[tooth] = time;
    quivers[tooth] = performance.now();
    if (!canSound()) return;
    const before = sound.playing[tooth];
    if (before) {
      before.gain.gain.setValueAtTime(1, time);
      before.gain.gain.linearRampToValueAtTime(0, time + 0.01);
      before.source.stop(time + 0.02);
    }
    const source = sound.context.createBufferSource(),
      gain = sound.context.createGain();
    source.buffer = bufferOf(tooth);
    source.connect(gain).connect(sound.output);
    source.start(time);
    sound.playing[tooth] = { source, gain };
  }
  const soundTime = () => (canSound() ? sound.context.currentTime : performance.now() / 1000);

  /* ---- 紙を動かす ---- */
  /* rows 行だけ紙を動かす。isSounding なら、通った穴を seconds 秒の中の通った時刻に鳴らす */
  function movePaper(rows, isSounding, seconds) {
    const from = state.position,
      to = clamp(from + rows, 0, C.ROWS);
    state.position = to;
    if (!isSounding || from === to) return;
    const now = soundTime();
    for (const { tooth, ratio } of C.crossingsOf(state.card, from - 0.5, to - 0.5))
      pluck(tooth, now + ratio * seconds);
  }

  function requestDraw() {
    if (isAsked) return;
    isAsked = true;
    requestAnimationFrame(onFrame);
  }
  function onFrame(now) {
    isAsked = false;
    /* しばらく止まっていた後の1コマ目は、1/60 秒ぶんの動きとみなす */
    const seconds = now - lastFrame < 100 ? (now - lastFrame) / 1000 : 1 / 60;
    lastFrame = now;
    if (pendingRows) {
      const rows = pendingRows;
      pendingRows = 0;
      movePaper(rows, true, seconds);
    }
    glide(now);
    showPosition();
    draw(now);
    if (glideFrom || quivers.some((start) => now - start < QUIVER_MS)) requestDraw();
  }

  /* 紙を頭まで、音を出さずに戻す */
  let glideFrom = null;
  function glide(now) {
    if (!glideFrom) return;
    if (glideFrom.start === null) glideFrom.start = now;
    const t = isCalm ? 1 : Math.min(1, (now - glideFrom.start) / 700);
    movePaper(glideFrom.position * (1 - t) ** 3 - state.position, false);
    if (t === 1) glideFrom = null;
  }
  $('rewindBtn').addEventListener('click', () => {
    glideFrom = { position: state.position, start: null };
    log('紙を頭に戻します');
    crank.focus({ preventScroll: true });
    requestDraw();
  });

  /* ---- ハンドル ---- */
  const grip = { pointer: null, angle: 0, turned: -38 };
  /* 中心に近い所は、少しの動きで角度が大きく変わるので使わない(null) */
  function angleAt(e) {
    const box = crank.getBoundingClientRect();
    const x = e.clientX - box.left - box.width / 2,
      y = e.clientY - box.top - box.height / 2;
    return Math.hypot(x, y) < box.width * 0.09 ? null : (Math.atan2(y, x) * 180) / Math.PI;
  }
  function turnCrank(degrees) {
    if (!degrees) return;
    if (!hasCranked) {
      hasCranked = true;
      log('ハンドルを回し始めました');
    }
    grip.turned = (grip.turned + degrees) % 360;
    crank.style.setProperty('--angle', grip.turned + 'deg');
    pendingRows += (degrees / 360) * C.ROWS_PER_TURN;
    glideFrom = null;
    requestDraw();
  }
  crank.addEventListener('pointerdown', (e) => {
    if (grip.pointer !== null || e.button > 0) return;
    grip.pointer = e.pointerId;
    grip.angle = angleAt(e);
    crank.setPointerCapture(e.pointerId);
    crank.classList.add('is-held');
  });
  crank.addEventListener('pointermove', (e) => {
    if (e.pointerId !== grip.pointer) return;
    const angle = angleAt(e);
    if (angle !== null && grip.angle !== null) turnCrank(C.turnOf(grip.angle, angle));
    if (angle !== null) grip.angle = angle;
  });
  function releaseCrank(e) {
    if (e.pointerId !== grip.pointer) return;
    grip.pointer = null;
    crank.classList.remove('is-held');
  }
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture'])
    crank.addEventListener(type, releaseCrank);

  /* iPhone と Android では、指を離した時に初めて音を使えるようになる */
  for (const type of ['pointerdown', 'pointerup', 'keydown'])
    document.addEventListener(type, wakeSound, { passive: true });
  document.addEventListener('visibilitychange', () => {
    if (!sound.context) return;
    if (document.hidden) sound.context.suspend();
    else sound.context.resume().catch(() => {});
  });

  /* ---- 画面の文 ---- */
  function showProblem(text) {
    $('problemText').textContent = say(text);
    $('problemText').hidden = false;
  }
  function guideOf() {
    if (hasCranked && !canSound()) return '一度画面をタップすると音が出ます';
    return hasCranked ? '' : 'ハンドルを回すと鳴ります';
  }
  function showGuide() {
    const isAtEnd = state.position >= C.ROWS;
    const text = isAtEnd ? '' : guideOf();
    $('rewindBtn').hidden = !isAtEnd;
    $('guideText').classList.toggle('is-quiet', !text);
    if (text && $('guideText').textContent !== say(text)) $('guideText').textContent = say(text);
  }
  function showPosition() {
    const shown = state.position.toFixed(1);
    if (paper.dataset.position !== shown) paper.dataset.position = shown;
    const row = String(Math.floor(state.position));
    if (crank.getAttribute('aria-valuenow') !== row) crank.setAttribute('aria-valuenow', row);
    showGuide();
  }

  /* ---- 描く ---- */
  const ctx = paper.getContext('2d');
  const COMB_HEIGHT = 74;
  const MARGIN_ROWS = 4; // カードの前と後ろの、穴を開けられない紙
  const QUIVER_MS = 420;
  const quivers = Array(C.TEETH).fill(-Infinity); // 歯が最後に弾かれた時刻
  const layout = { width: 0, height: 0, ratio: 1, pitch: 0, left: 0, comb: 0 };

  function measure() {
    const box = paper.getBoundingClientRect();
    layout.width = box.width;
    layout.height = box.height;
    layout.ratio = Math.min(3, window.devicePixelRatio || 1);
    paper.width = Math.round(box.width * layout.ratio);
    paper.height = Math.round(box.height * layout.ratio);
    const paperWidth = Math.min(box.width - 12, 560);
    layout.pitch = paperWidth / (C.TEETH + 1); // 左右に半列ずつの余白
    layout.left = (box.width - paperWidth) / 2;
    layout.comb = box.height - COMB_HEIGHT;
    drawWood();
    requestDraw();
  }
  const xOf = (tooth) => layout.left + (tooth + 1) * layout.pitch;
  const yOf = (row) => layout.comb - (row + 0.5 - state.position) * layout.pitch;

  /* いつも同じ値になる、0〜1 のばらつき */
  function scatterOf(n) {
    const value = Math.sin(n * 127.1 + 311.7) * 43758.5453;
    return value - Math.floor(value);
  }

  function drawPaper() {
    const { pitch, left, width } = layout;
    const right = width - left;
    const top = Math.max(-20, yOf(C.ROWS - 0.5 + MARGIN_ROWS)),
      bottom = Math.min(layout.comb, yOf(-0.5 - MARGIN_ROWS));
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, width, layout.comb);
    ctx.clip();
    ctx.shadowColor = 'rgba(60, 42, 20, 0.35)';
    ctx.shadowBlur = 10;
    ctx.shadowOffsetY = 2;
    ctx.fillStyle = '#f4ead3';
    ctx.fillRect(left, top, right - left, bottom - top);
    ctx.shadowColor = 'transparent';

    const firstRow = clamp(Math.floor(state.position) - 1, 0, C.ROWS),
      lastRow = clamp(Math.ceil(state.position + layout.comb / pitch) + 1, 0, C.ROWS);
    ctx.lineWidth = 1;
    ctx.strokeStyle = 'rgba(128, 92, 48, 0.3)';
    ctx.beginPath();
    for (let tooth = 0; tooth < C.TEETH; tooth++) {
      ctx.moveTo(xOf(tooth), Math.max(top, yOf(C.ROWS - 0.5)));
      ctx.lineTo(xOf(tooth), Math.min(bottom, yOf(-0.5)));
    }
    ctx.stroke();
    /* 横の線は行の境目。2行(4分音符)ごとに薄く、8行(1小節)ごとに濃く引く */
    ctx.font = `500 11px ${getComputedStyle(document.body).fontFamily}`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'bottom';
    for (let row = firstRow; row <= lastRow; row++) {
      if (row % 2) continue;
      const y = yOf(row - 0.5),
        isBar = row % 8 === 0;
      ctx.strokeStyle = isBar ? 'rgba(112, 74, 32, 0.75)' : 'rgba(128, 92, 48, 0.22)';
      ctx.beginPath();
      ctx.moveTo(xOf(-0.5), y);
      ctx.lineTo(xOf(C.TEETH - 0.5), y);
      ctx.stroke();
      if (isBar && row < C.ROWS) {
        ctx.fillStyle = '#7a5326';
        ctx.fillText(String(row / 8 + 1), left + 3, y - 2);
      }
    }
    for (let row = firstRow; row < lastRow; row++)
      for (let tooth = 0; tooth < C.TEETH; tooth++)
        drawCell(state.card.rows[row][tooth], xOf(tooth), yOf(row), row * C.TEETH + tooth);

    /* 箱に入っていく所の影 */
    const shade = ctx.createLinearGradient(0, layout.comb - 16, 0, layout.comb);
    shade.addColorStop(0, 'rgba(50, 32, 12, 0)');
    shade.addColorStop(1, 'rgba(50, 32, 12, 0.4)');
    ctx.fillStyle = shade;
    ctx.fillRect(left, layout.comb - 16, right - left, 16);
    ctx.restore();
  }

  function drawCell(cell, x, y, seed) {
    const r = layout.pitch * 0.31;
    if (cell === '2' || cell === '3') {
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate((scatterOf(seed) - 0.5) * 0.3);
      ctx.fillStyle = 'rgba(214, 186, 128, 0.62)';
      ctx.fillRect(-layout.pitch * 0.5, -layout.pitch * 0.4, layout.pitch, layout.pitch * 0.8);
      ctx.strokeStyle = 'rgba(150, 116, 58, 0.55)';
      ctx.strokeRect(-layout.pitch * 0.5, -layout.pitch * 0.4, layout.pitch, layout.pitch * 0.8);
      ctx.restore();
    }
    if (cell === '2') {
      ctx.strokeStyle = 'rgba(120, 88, 40, 0.4)';
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.stroke();
    }
    if (!C.isHole(cell)) return;
    ctx.fillStyle = '#5b4a36';
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
    /* 穴の底(台の色)。上の縁に紙の厚みの影を残す */
    ctx.fillStyle = '#8d7c66';
    ctx.beginPath();
    ctx.ellipse(x, y + r * 0.16, r * 0.9, r * 0.82, 0, 0, Math.PI * 2);
    ctx.fill();
  }

  /* 櫛歯。低い音ほど長い。弾かれた歯は横に震える */
  const NOTES = { ja: ['ド', 'レ', 'ミ', 'ファ', 'ソ', 'ラ', 'シ'], en: [...'CDEFGAB'] };
  const noteOf = (tooth) => NOTES[window.I18n && I18n.language === 'en' ? 'en' : 'ja'][tooth % 7];
  function drawComb(now) {
    const { width, height, comb, pitch } = layout;
    const metal = ctx.createLinearGradient(0, comb, 0, height);
    metal.addColorStop(0, '#2a1a0d');
    metal.addColorStop(0.55, '#3a2412');
    metal.addColorStop(1, '#4f3018');
    ctx.fillStyle = metal;
    ctx.fillRect(0, comb, width, height - comb);
    ctx.fillStyle = 'rgba(0, 0, 0, 0.45)';
    ctx.fillRect(0, comb, width, 3);

    /* 歯の根元の高さ。低い歯ほど長いので、留めてある板は右上がりになる */
    const rootOf = (tooth) => height - 22 - tooth * 1.5;
    const brass = ctx.createLinearGradient(0, comb, 0, height - 24);
    brass.addColorStop(0, '#f3dda6');
    brass.addColorStop(1, '#b08740');
    const barLeft = xOf(-0.5),
      barWidth = pitch * C.TEETH;
    for (let tooth = 0; tooth < C.TEETH; tooth++) {
      const age = (now - quivers[tooth]) / QUIVER_MS,
        isRinging = age >= 0 && age < 1;
      const sway = isRinging && !isCalm ? Math.sin(age * 60) * (1 - age) ** 2 * 2.4 : 0;
      const x = xOf(tooth),
        half = pitch * 0.33,
        root = rootOf(tooth);
      ctx.fillStyle = isRinging ? '#fff3cf' : brass;
      ctx.beginPath();
      ctx.moveTo(x - half, root);
      ctx.lineTo(x - half * 0.8 + sway, comb + 4);
      ctx.lineTo(x + half * 0.8 + sway, comb + 4);
      ctx.lineTo(x + half, root);
      ctx.fill();
      /* 歯の根元のおもり。低い歯ほど大きい */
      ctx.fillStyle = 'rgba(70, 44, 12, 0.35)';
      const weight = 22 - tooth * 1.3;
      ctx.fillRect(x - half * 0.7, root - weight, half * 1.4, weight);
    }
    ctx.fillStyle = '#d9b873';
    ctx.beginPath();
    ctx.moveTo(barLeft, height - 3);
    ctx.lineTo(barLeft, rootOf(-0.5));
    ctx.lineTo(barLeft + barWidth, rootOf(C.TEETH - 0.5));
    ctx.lineTo(barLeft + barWidth, height - 3);
    ctx.fill();
    ctx.fillStyle = '#3a2208';
    ctx.font = `500 11px ${getComputedStyle(document.body).fontFamily}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (let tooth = 0; tooth < C.TEETH; tooth++)
      ctx.fillText(noteOf(tooth), xOf(tooth), height - 12, pitch);
  }

  function draw(now) {
    if (!state.card || !layout.width) return;
    ctx.setTransform(layout.ratio, 0, 0, layout.ratio, 0, 0);
    ctx.clearRect(0, 0, layout.width, layout.height);
    drawPaper();
    drawComb(now);
  }

  /* 箱の木目。大きさが変わった時だけ描く */
  function drawWood() {
    const wood = $('wood'),
      box = wood.getBoundingClientRect(),
      pen = wood.getContext('2d');
    wood.width = Math.round(box.width * layout.ratio);
    wood.height = Math.round(box.height * layout.ratio);
    pen.scale(layout.ratio, layout.ratio);
    const base = pen.createLinearGradient(0, 0, 0, box.height);
    base.addColorStop(0, '#5f3b1e');
    base.addColorStop(1, '#472a14');
    pen.fillStyle = base;
    pen.fillRect(0, 0, box.width, box.height);
    for (let i = 0; i < box.height / 2.2; i++) {
      const y = i * 2.2 + scatterOf(i) * 3,
        bend = 5 + scatterOf(i + 50) * 3;
      pen.strokeStyle =
        scatterOf(i + 9) > 0.45
          ? `rgba(28, 14, 4, ${0.06 + scatterOf(i + 3) * 0.2})`
          : `rgba(214, 158, 96, ${0.03 + scatterOf(i + 5) * 0.09})`;
      pen.lineWidth = 0.5 + scatterOf(i + 7) * 1.5;
      pen.beginPath();
      for (let x = 0; x <= box.width + 12; x += 12)
        pen.lineTo(x, y + Math.sin(x / 90 + y / 70) * bend + Math.sin(x / 37 + y / 23) * 1.2);
      pen.stroke();
    }
  }

  /* ---- 始める ---- */
  function useCard(card) {
    state.card = card;
    paper.dataset.card = card.id;
    requestDraw();
  }
  new ResizeObserver(measure).observe($('stage'));
  document.addEventListener('i18n-ready', () => {
    showGuide();
    requestDraw();
  });
  setTimeout(prepareTones, 200, 0);
  fetch('./music-box-cards.json')
    .then((response) => {
      if (!response.ok) throw new Error('HTTP ' + response.status);
      return response.json();
    })
    .then((cards) => {
      useCard(C.parseCard(cards[0]));
      log.started('カード「' + cards[0].name + '」');
    })
    .catch((e) => {
      log.error('見本のカードを読めませんでした', e);
      showProblem('オルゴールを用意できませんでした。ページを読み込み直してください。');
    });
})();
