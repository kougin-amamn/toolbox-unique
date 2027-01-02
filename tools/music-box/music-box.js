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
  /* 覚えておく物。cards は自分のカード(見本は入れない)、guide は案内をどこまで見たか(1 回した・2 開けた) */
  const keep = { cards: [], current: '', volume: 80, guide: 0 };
  let pendingRows = 0, // ハンドルが回したぶん。次の1コマで紙に渡す
    lastFrame = 0,
    isAsked = false,
    isSaveProblem = false; // 今出している知らせが、保存できない事か(保存できたら消す)
  let hasCranked = false,
    hasPunched = false;

  /* ---- 音 ---- */
  const TONE_RATE = 44100; // 端末の周波数と違っても、鳴らす時に直される
  const sound = {
    context: null,
    output: null, // 歯の音をまとめる所
    volume: null,
    buffers: [],
    playing: [],
    lastTimes: Array(C.TEETH).fill(null), // 歯が最後に鳴った、音の時計の時刻
    waiting: null, // 音がまだ使えない時に開けた穴の歯。使えるようになったら鳴らす
  };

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
      limiter.threshold.value = -10;
      limiter.knee.value = 0;
      limiter.ratio.value = 20;
      limiter.attack.value = 0.001;
      limiter.release.value = 0.15;
      sound.output = sound.context.createGain();
      /* 音量は圧縮の後に掛ける。先に掛けると、小さくしても山があまり下がらない */
      sound.volume = sound.context.createGain();
      sound.volume.gain.value = gainOf(keep.volume);
      sound.output.connect(body).connect(limiter).connect(sound.volume);
      sound.volume.connect(sound.context.destination);
      sound.context.onstatechange = onSoundChange;
    }
    if (sound.context.state !== 'running') sound.context.resume().catch(() => {});
  }
  const gainOf = (volume) => (volume / 100) ** 1.5 * 0.75; // 耳に合わせて、小さい方を細かくする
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
    quivers[tooth] = performance.now();
    if (!canSound()) return; // 時刻も残さない(音の時計がまだ進んでいないため)
    if (!C.canPluck(sound.lastTimes[tooth], time)) return;
    sound.lastTimes[tooth] = time;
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
  const soundTime = () => (canSound() ? sound.context.currentTime : 0);
  /* 開けた穴の音。切る音に続けて鳴らす */
  function ringHole(tooth) {
    cut();
    pluck(tooth, soundTime() + 0.06);
  }
  function onSoundChange() {
    showGuide();
    const waiting = sound.waiting;
    if (!waiting || !canSound()) return;
    sound.waiting = null;
    if (performance.now() - waiting.at < 1000) ringHole(waiting.tooth);
  }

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
    coast(seconds);
    if (pendingRows) {
      const rows = pendingRows;
      pendingRows = 0;
      movePaper(rows, true, seconds);
    }
    glide(now);
    showPosition();
    draw(now);
    const isRinging = quivers.some((start) => now - start < QUIVER_MS);
    if (glideFrom || hand.speed || isRinging || now - chip.start < CHIP_MS) requestDraw();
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
    if (!degrees || !state.card) return;
    if (!hasCranked) {
      hasCranked = true;
      planSave();
      log('ハンドルを回し始めました');
    }
    grip.turned = (grip.turned + degrees) % 360;
    crank.style.setProperty('--angle', grip.turned + 'deg');
    pendingRows += (degrees / 360) * C.ROWS_PER_TURN;
    glideFrom = null;
    dropHand();
    requestDraw();
  }
  crank.addEventListener('pointerdown', (e) => {
    if (grip.pointer !== null || e.button > 0) return;
    dropHand();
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

  /* ---- 紙に触れる ---- */
  const TAP_SLOP = 8, // これより動いたら、紙を送る操作(px)
    LENS_DELAY = 350; // これより長く止まっていたら、拡大(ms)
  /* mode は null / touching(まだ決まらない)/ feeding(紙を送る)/ aiming(拡大して選ぶ)。speed は離した後に紙が進む勢い(行/秒) */
  const hand = { pointer: null, mode: null, x: 0, y: 0, startX: 0, startY: 0 };
  hand.speed = hand.release = hand.movedAt = hand.timer = 0;

  function cellAt(x, y) {
    const tooth = Math.round((x - layout.left) / layout.pitch) - 1,
      row = Math.floor(state.position + (layout.comb - y) / layout.pitch);
    const isInside = y < layout.comb && tooth >= 0 && tooth < C.TEETH && row >= 0 && row < C.ROWS;
    return isInside ? { row, tooth } : null;
  }

  /* ます目を次の状態にする。穴が開いたら、切る音の後にその音を鳴らす。変えられなかった時は false */
  function punch(row, tooth) {
    if (!ownCard()) return false;
    replaceCard(C.toggleCell(state.card, row, tooth));
    planSave();
    const isOpened = C.isHole(state.card.rows[row][tooth]);
    if (isOpened) {
      hasPunched = true;
      Object.assign(chip, { start: performance.now(), row, tooth });
      ToolKit.vibrate();
      if (!canSound()) sound.waiting = { tooth, at: performance.now() };
      ringHole(tooth);
    }
    log(
      `${row + 1}行目の${NOTES.ja[tooth % 7]}に${isOpened ? '穴を開けました' : 'テープを貼りました'}`,
    );
    requestDraw();
    return true;
  }

  /* 紙を切る短い音 */
  function cut() {
    if (!canSound()) return;
    const source = sound.context.createBufferSource(),
      gain = sound.context.createGain();
    if (!sound.cut) {
      const length = Math.round(TONE_RATE * 0.04);
      const noise = Float32Array.from(
        { length },
        (_, i) => (Math.random() * 2 - 1) * (1 - i / length) ** 4,
      );
      sound.cut = new AudioBuffer({ length, sampleRate: TONE_RATE });
      sound.cut.copyToChannel(noise, 0);
    }
    source.buffer = sound.cut;
    gain.gain.value = 0.35;
    source.connect(gain).connect(sound.output);
    source.start();
  }

  /* 紙に触れている操作をやめる(穴は開けない) */
  function dropHand() {
    clearTimeout(hand.timer);
    hand.pointer = hand.mode = null;
    hand.speed = hand.release = 0;
  }
  /* 勢いを付けて離した紙が、だんだん止まる */
  function coast(seconds) {
    if (!hand.speed) return;
    movePaper(hand.speed * seconds, false);
    hand.speed *= Math.exp(-3.2 * seconds);
    const isAtEdge = state.position === 0 || state.position === C.ROWS;
    if (Math.abs(hand.speed) < 0.4 || isAtEdge) hand.speed = 0;
  }
  function pointIn(e) {
    const box = paper.getBoundingClientRect();
    return { x: e.clientX - box.left, y: e.clientY - box.top };
  }

  paper.addEventListener('pointerdown', (e) => {
    if (hand.pointer !== null || grip.pointer !== null || e.button > 0 || !state.card) return;
    const wasCoasting = Math.abs(hand.speed) > 2;
    dropHand();
    glideFrom = null;
    cursor.isShown = false;
    const { x, y } = pointIn(e);
    Object.assign(hand, { pointer: e.pointerId, x, y, startX: x, startY: y });
    /* 勢いで進む紙を止めるために触れた時は、穴を開けない */
    hand.mode = wasCoasting ? 'feeding' : 'touching';
    paper.setPointerCapture(e.pointerId);
    if (wasCoasting) return;
    hand.timer = setTimeout(() => {
      hand.mode = 'aiming';
      requestDraw();
    }, LENS_DELAY);
  });
  paper.addEventListener('pointermove', (e) => {
    if (e.pointerId !== hand.pointer) return;
    const { x, y } = pointIn(e);
    /* 動き始めの1回は、ためていた動きが一度に出るので、勢いには数えない */
    const isStarting =
      hand.mode === 'touching' && Math.hypot(x - hand.startX, y - hand.startY) > TAP_SLOP;
    if (isStarting) {
      clearTimeout(hand.timer);
      hand.mode = 'feeding';
    }
    if (hand.mode === 'feeding') {
      const rows = (y - hand.y) / layout.pitch,
        seconds = Math.max(0.004, (e.timeStamp - hand.movedAt) / 1000);
      movePaper(rows, false);
      hand.release = isStarting ? 0 : clamp(rows / seconds, -60, 60);
      hand.movedAt = e.timeStamp;
    }
    if (hand.mode !== 'touching') {
      hand.x = x;
      hand.y = y;
      requestDraw();
    }
  });
  paper.addEventListener('pointerup', (e) => {
    if (e.pointerId !== hand.pointer) return;
    const { mode, x, y, release } = hand;
    const isFlung = mode === 'feeding' && e.timeStamp - hand.movedAt < 60 && !isCalm;
    dropHand();
    if (isFlung) hand.speed = release;
    const cell = mode === 'feeding' ? null : cellAt(x, y);
    if (cell) punch(cell.row, cell.tooth);
    requestDraw();
  });
  for (const type of ['pointercancel', 'lostpointercapture'])
    paper.addEventListener(type, (e) => {
      if (e.pointerId !== hand.pointer) return;
      dropHand();
      requestDraw();
    });
  paper.addEventListener('contextmenu', (e) => e.preventDefault()); // 長押しでメニューを出さない

  /* ---- キーボード ---- */
  const cursor = { row: 0, tooth: 0, isShown: false };
  const STEPS = { ArrowUp: [1, 0], ArrowDown: [-1, 0], ArrowRight: [0, 1], ArrowLeft: [0, -1] };
  function announce(text) {
    $('liveText').textContent = say(text, { 行: cursor.row + 1, 音: noteOf(cursor.tooth) });
  }
  const hasHoleAtCursor = () => C.isHole(state.card.rows[cursor.row][cursor.tooth]);
  const seenRows = () => Math.max(1, Math.floor(layout.comb / layout.pitch) - 1);
  /* 選んだ行が見えるように、紙を動かす */
  function showCursor() {
    const wanted = clamp(state.position, cursor.row + 1 - seenRows(), cursor.row);
    hand.speed = 0;
    glideFrom = null;
    movePaper(wanted - state.position, false);
    cursor.isShown = true;
    requestDraw();
  }
  paper.addEventListener('keydown', (e) => {
    if (!state.card || e.ctrlKey || e.metaKey || e.altKey) return;
    const step = STEPS[e.key];
    if (!step && e.key !== 'Enter' && e.key !== ' ') return;
    e.preventDefault();
    /* 久しぶりに選ぶ時は、見えている紙から始める */
    const top = state.position + seenRows();
    if (!cursor.isShown && (cursor.row < state.position || cursor.row > top))
      cursor.row = Math.min(C.ROWS - 1, Math.ceil(state.position));
    if (step) {
      cursor.row = clamp(cursor.row + step[0], 0, C.ROWS - 1);
      cursor.tooth = clamp(cursor.tooth + step[1], 0, C.TEETH - 1);
      announce(hasHoleAtCursor() ? '{行}行目 {音} 穴があります' : '{行}行目 {音}');
    } else if (!e.repeat && punch(cursor.row, cursor.tooth)) {
      announce(
        hasHoleAtCursor() ? '{行}行目 {音} 穴を開けました' : '{行}行目 {音} テープでふさぎました',
      );
    }
    showCursor();
  });
  paper.addEventListener('blur', () => {
    cursor.isShown = false;
    requestDraw();
  });
  crank.addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const isForward = e.key === 'ArrowRight' || e.key === 'ArrowUp',
      isBack = e.key === 'ArrowLeft' || e.key === 'ArrowDown';
    if (!isForward && !isBack) return;
    e.preventDefault();
    turnCrank(((isForward ? 1 : -1) * 360) / C.ROWS_PER_TURN);
  });

  /* iPhone と Android では、指を離した時に初めて音を使えるようになる */
  for (const type of ['pointerdown', 'pointerup', 'keydown'])
    document.addEventListener(type, wakeSound, { passive: true });
  document.addEventListener('visibilitychange', () => {
    if (!sound.context) return;
    if (document.hidden) sound.context.suspend().catch(() => {});
    else sound.context.resume().catch(() => {});
  });

  /* ---- 画面の文 ---- */
  function showProblem(text) {
    $('problemText').textContent = say(text);
    $('problem').hidden = false;
  }
  function hideProblem() {
    $('problem').hidden = true;
    isSaveProblem = false;
  }
  $('problemClose').addEventListener('click', hideProblem);
  function guideOf() {
    if (hasCranked && !canSound()) return '一度画面をタップすると音が出ます';
    if (!hasCranked) return 'ハンドルを回すと鳴ります';
    return hasPunched ? '' : '紙をタップすると穴が開きます';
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
  const CHIP_MS = 520;
  const chip = { start: -Infinity, row: 0, tooth: 0 }; // 切り落とした丸い紙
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

    if (cursor.isShown) {
      ctx.strokeStyle = '#a3341f';
      ctx.lineWidth = 2.5;
      const size = pitch * 0.96;
      ctx.strokeRect(xOf(cursor.tooth) - size / 2, yOf(cursor.row) - size / 2, size, size);
    }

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

  /* 切り落とした丸い紙が、回りながら落ちる */
  function drawChip(now) {
    const age = (now - chip.start) / CHIP_MS;
    if (isCalm || age < 0 || age >= 1) return;
    const r = layout.pitch * 0.3;
    ctx.save();
    ctx.globalAlpha = 1 - age ** 3;
    ctx.translate(xOf(chip.tooth) + age * 14, yOf(chip.row) + age * age * 120);
    ctx.rotate(age * 5);
    ctx.fillStyle = '#fffaf0';
    ctx.strokeStyle = 'rgba(112, 74, 32, 0.6)';
    ctx.beginPath();
    ctx.ellipse(0, 0, r, r * (0.35 + 0.65 * Math.abs(Math.cos(age * 9))), 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }

  /* 長押しの拡大。指で隠れないように、指の上(上が狭ければ横)に丸く出す */
  const LENS = { radius: 62, scale: 2.1, distance: 104 };
  function drawLens() {
    const cell = hand.mode === 'aiming' ? cellAt(hand.x, hand.y) : null;
    $('lensText').hidden = !cell;
    if (!cell) return;
    const { radius, scale, distance } = LENS;
    const x = xOf(cell.tooth),
      y = yOf(cell.row);
    let lensX = clamp(hand.x, radius + 4, layout.width - radius - 4),
      lensY = hand.y - distance;
    if (lensY < radius + 34) {
      lensY = radius + 34;
      if (hand.y - lensY < distance - 20)
        lensX = hand.x > layout.width / 2 ? hand.x - distance : hand.x + distance;
    }
    ctx.save();
    ctx.beginPath();
    ctx.arc(lensX, lensY, radius, 0, Math.PI * 2);
    ctx.fillStyle = '#ccc4b5';
    ctx.fill();
    ctx.save();
    ctx.clip();
    ctx.translate(lensX, lensY);
    ctx.scale(scale, scale);
    ctx.translate(-x, -y);
    drawPaper();
    ctx.strokeStyle = '#a3341f';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(x, y, layout.pitch * 0.42, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
    ctx.strokeStyle = '#4f3018';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(lensX, lensY, radius, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
    const name = $('lensText');
    name.textContent = noteOf(cell.tooth);
    name.style.transform = `translate(${lensX}px, ${lensY - radius - 2}px) translate(-50%, -100%)`;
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
    drawChip(now);
    drawComb(now);
    drawLens();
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

  /* ---- カードと保存 ---- */
  const STORE = 'music-box',
    BROKEN_STORE = 'music-box-broken';
  const MAX_CARDS = 10;
  let samples = [],
    saveTimer = 0,
    canSave = true; // 壊れた保存データを取っておけなかった時は、上書きしない

  function loadSave() {
    try {
      const text = localStorage.getItem(STORE);
      if (text === null) return;
      const saved = C.parseSave(text);
      if (saved) {
        Object.assign(keep, saved);
        hasCranked = keep.guide >= 1;
        hasPunched = keep.guide >= 2;
        return;
      }
      canSave = false;
      localStorage.setItem(BROKEN_STORE, text);
      canSave = true;
      log.warn('保存したカードを読めませんでした。元のデータは ' + BROKEN_STORE + ' に残しました');
      showProblem('保存したカードを読めませんでした。元のデータは残し、見本で始めます。');
    } catch (e) {
      log.warn('保存したカードを読めませんでした', e);
      showProblem('保存したカードを読めませんでした。見本で始めます。');
    }
  }
  function saveNow() {
    clearTimeout(saveTimer);
    saveTimer = 0;
    try {
      if (!canSave) throw new Error('壊れた保存データを取っておけなかったため、上書きしません');
      keep.guide = hasPunched ? 2 : hasCranked ? 1 : 0;
      localStorage.setItem(STORE, JSON.stringify({ version: 1, ...keep }));
      if (isSaveProblem) hideProblem();
    } catch (e) {
      log.warn('カードを保存できませんでした', e);
      showProblem('カードを保存できませんでした。このページを閉じると、変えた所が消えます。');
      isSaveProblem = true;
    }
  }
  function planSave() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveNow, 300);
  }
  ToolKit.addSave(() => {
    if (saveTimer) saveNow();
  });

  /* 別のタブで保存された時: カードを取り込む。今のカードにまだ保存していない変更があれば、それを優先する */
  addEventListener('storage', (e) => {
    const saved = e.key === STORE && e.newValue ? C.parseSave(e.newValue) : null;
    if (!saved || !state.card) return;
    const mine = state.card;
    keep.cards = saved.cards;
    if (saveTimer && !isSample(mine)) {
      if (keep.cards.some((card) => card.id === mine.id)) replaceCard(mine);
      else keep.cards = keep.cards.concat(mine);
    }
    const same = samples.concat(keep.cards).find((card) => card.id === mine.id);
    if (!same) state.position = 0;
    useCard(same || samples[0]);
  });

  const isSample = (card) => samples.some((sample) => sample.id === card.id);
  /* 変えたカードを、自分のカードの並びの同じ場所に入れる */
  function replaceCard(card) {
    state.card = card;
    keep.cards = keep.cards.map((own) => (own.id === card.id ? card : own));
  }
  function addCard(rows) {
    let number = 1;
    while (keep.cards.some((card) => card.id === 'card-' + number)) number++;
    const card = C.createCard('card-' + number, 'カード ' + number);
    if (rows) card.rows = rows;
    keep.cards = keep.cards.concat(card);
    return card;
  }
  /* 穴を開ける前に呼ぶ。見本なら写しを作る。作れない時は false */
  function ownCard() {
    if (!isSample(state.card)) return true;
    if (keep.cards.length >= MAX_CARDS) {
      showProblem('自分のカードは10枚までです。設定で、どれかを捨ててください。');
      return false;
    }
    useCard(addCard(state.card.rows));
    log('見本の写しを自分のカードにしました');
    return true;
  }
  function useCard(card) {
    state.card = card;
    keep.current = card.id;
    paper.dataset.card = card.id;
    showCards();
    requestDraw();
  }
  /* 別のカードに替える。紙は頭から */
  function changeCard(card) {
    dropHand();
    glideFrom = null;
    state.position = pendingRows = 0;
    useCard(card);
    saveNow();
    log('カードを替えました: ' + card.name);
  }

  function showCards() {
    const select = $('cardSelect');
    select.replaceChildren(
      ...samples.concat(keep.cards).map((card) => {
        const number = /^カード (\d+)$/.exec(card.name);
        const name = number ? say('カード {番号}', { 番号: number[1] }) : say(card.name);
        return new Option(name, card.id, false, card.id === state.card.id);
      }),
    );
    $('newCardBtn').disabled = keep.cards.length >= MAX_CARDS;
    $('deleteCardBtn').disabled = isSample(state.card);
  }
  $('cardSelect').addEventListener('change', (e) =>
    changeCard(samples.concat(keep.cards).find((card) => card.id === e.target.value)),
  );
  $('newCardBtn').addEventListener('click', () => changeCard(addCard()));
  $('deleteCardBtn').addEventListener('click', () => {
    if (!confirm(say('このカードを捨てますか? 元には戻せません。'))) return;
    keep.cards = keep.cards.filter((card) => card.id !== state.card.id);
    changeCard(samples[0]);
  });
  $('volumeRange').addEventListener('input', (e) => {
    keep.volume = Number(e.target.value);
    if (sound.volume) sound.volume.gain.value = gainOf(keep.volume);
    planSave();
  });

  /* ---- 始める ---- */
  const observer = new ResizeObserver(measure);
  for (const el of [paper, $('wood')]) observer.observe(el);
  document.addEventListener('i18n-ready', () => {
    if (state.card) showCards();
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
      samples = cards.map(C.parseCard);
      loadSave();
      $('volumeRange').value = keep.volume;
      useCard(samples.concat(keep.cards).find((card) => card.id === keep.current) || samples[0]);
      log.started('カード「' + state.card.name + '」');
    })
    .catch((e) => {
      log.error('見本のカードを読めませんでした', e);
      showProblem('オルゴールを用意できませんでした。ページを読み込み直してください。');
    });
})();
