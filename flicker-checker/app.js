'use strict';

/* ============================================================
 * チラつきチェッカー
 * カメラのローリングシャッターで出る縞模様を、行（または列）ごとの
 * 明るさの周波数解析で検出する。
 * ============================================================ */

const CONFIG = {
  MAX_SIDE: 480,            // 解析用に縮小するときの長辺ピクセル数
  AVG_ALPHA: 0.25,          // スペクトルの平均化の強さ（小さいほど安定）
  DEFAULT_READOUT_MS: 25,   // カメラの読み取り時間の初期値（端末で異なる）
  STORAGE_KEY: 'flickerChecker.readoutMs',
  SNR_DETECT: 8,            // ピークが周囲の何倍あれば検出とみなすか
  DEPTH_DETECT: 0.01,       // 明暗差 1% 以上で検出
  DEPTH_STRONG: 0.05,       // 明暗差 5% 以上で強いチラつき
  MIN_MEAN: 12,             // これより暗いと判定しない（0-255）
  MAX_MEAN: 245,            // これより明るいと白飛び
  UI_INTERVAL_MS: 250       // 数値表示の更新間隔
};

/* ---------- 解析（DOMに依存しない純粋な関数） ---------- */

const trigCache = new Map();
function getTrig(N) {
  let t = trigCache.get(N);
  if (!t) {
    const cos = new Float64Array(N);
    const sin = new Float64Array(N);
    for (let i = 0; i < N; i++) {
      cos[i] = Math.cos((2 * Math.PI * i) / N);
      sin[i] = Math.sin((2 * Math.PI * i) / N);
    }
    t = { cos, sin };
    trigCache.set(N, t);
  }
  return t;
}

/**
 * 1次元の明るさの並びを解析する。
 * @param {Float32Array} signal 行ごと（または列ごと）の平均の明るさ
 * @param {Float64Array|null} prevAvg 前のフレームまでの平均パワースペクトル
 */
function analyzeSignal(signal, prevAvg) {
  const N = signal.length;
  let mean = 0;
  for (let i = 0; i < N; i++) mean += signal[i];
  mean /= N;

  // 直線的な明るさの傾き（照明ムラ）を取り除く
  const xm = (N - 1) / 2;
  let sxy = 0, sxx = 0;
  for (let i = 0; i < N; i++) {
    const dx = i - xm;
    sxy += dx * (signal[i] - mean);
    sxx += dx * dx;
  }
  const slope = sxx > 0 ? sxy / sxx : 0;

  const detrended = new Float32Array(N);
  const windowed = new Float64Array(N);
  let wsum = 0;
  for (let i = 0; i < N; i++) {
    const v = signal[i] - mean - slope * (i - xm);
    const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (N - 1)); // ハン窓
    detrended[i] = v;
    windowed[i] = v * w;
    wsum += w;
  }

  const kMin = 2;
  const kMax = Math.max(kMin + 2, Math.floor(N / 3));
  const { cos, sin } = getTrig(N);
  const power = new Float64Array(kMax + 2);
  for (let k = 1; k <= kMax + 1; k++) {
    let re = 0, im = 0;
    for (let i = 0; i < N; i++) {
      const idx = (k * i) % N;
      re += windowed[i] * cos[idx];
      im -= windowed[i] * sin[idx];
    }
    power[k] = re * re + im * im;
  }

  // フレーム間で平均して安定させる
  let avg;
  if (prevAvg && prevAvg.length === power.length) {
    avg = prevAvg;
    for (let k = 0; k < power.length; k++) {
      avg[k] = avg[k] * (1 - CONFIG.AVG_ALPHA) + power[k] * CONFIG.AVG_ALPHA;
    }
  } else {
    avg = power;
  }

  // ノイズの大きさ（中央値）
  const band = Array.from(avg.subarray(kMin, kMax + 1)).sort((x, y) => x - y);
  const median = Math.max(band[Math.floor(band.length / 2)] || 0, 1e-12);

  // ピークを探す
  let kp = kMin;
  for (let k = kMin + 1; k <= kMax; k++) if (avg[k] > avg[kp]) kp = k;

  // 一番強いのが倍音（2倍・3倍）だった場合は、元の周波数を採用する
  for (const div of [3, 2]) {
    const kc = Math.round(kp / div);
    if (kc < kMin) continue;
    let best = kc;
    for (let k = Math.max(kMin, kc - 1); k <= Math.min(kMax, kc + 1); k++) {
      if (avg[k] > avg[best]) best = k;
    }
    if (avg[best] > 0.2 * avg[kp] && avg[best] / median >= CONFIG.SNR_DETECT) {
      kp = best;
      break;
    }
  }

  // 放物線補間でピーク位置と高さを細かく求める
  const a0 = Math.sqrt(avg[kp - 1]);
  const a1 = Math.sqrt(avg[kp]);
  const a2 = Math.sqrt(avg[kp + 1]);
  const denom = a0 - 2 * a1 + a2;
  let delta = denom !== 0 ? (0.5 * (a0 - a2)) / denom : 0;
  if (!Number.isFinite(delta) || Math.abs(delta) > 0.5) delta = 0;
  const peakAmp = Math.max(a1, a1 - 0.25 * (a0 - a2) * delta);

  const snr = avg[kp] / median;
  const amplitude = (2 * peakAmp) / wsum;
  const depth = mean > 0 ? amplitude / mean : 0;

  return {
    N, mean, detrended, avg, kMin, kMax,
    kInt: kp,
    kPeak: kp + delta,
    snr, depth, median,
    dark: mean < CONFIG.MIN_MEAN,
    saturated: mean > CONFIG.MAX_MEAN
  };
}

function classify(result) {
  if (!result) return 'idle';
  if (result.dark) return 'dark';
  if (result.saturated) return 'saturated';
  const detected = result.snr >= CONFIG.SNR_DETECT && result.depth >= CONFIG.DEPTH_DETECT;
  if (!detected) return 'none';
  return result.depth >= CONFIG.DEPTH_STRONG ? 'strong' : 'weak';
}

function cyclesToHz(cycles, readoutMs) {
  return cycles / (readoutMs / 1000);
}

/* ---------- 画面まわり ---------- */

function init() {
  const $ = (id) => document.getElementById(id);
  const el = {
    video: $('video'),
    work: $('work'),
    enhanced: $('enhanced'),
    placeholder: $('placeholder'),
    startBtn: $('startBtn'),
    pauseBtn: $('pauseBtn'),
    resetBtn: $('resetBtn'),
    mMax: $('mMax'),
    mLevel: $('mLevel'),
    exposureBox: $('exposureBox'),
    exposure: $('exposure'),
    exposureLabel: $('exposureLabel'),
    notice: $('notice'),
    verdict: $('verdict'),
    verdictTitle: $('verdictTitle'),
    verdictSub: $('verdictSub'),
    mFreq: $('mFreq'),
    mDepth: $('mDepth'),
    mCycles: $('mCycles'),
    mSnr: $('mSnr'),
    hint: $('hint'),
    profile: $('profile'),
    spectrum: $('spectrum'),
    cal100: $('cal100'),
    cal120: $('cal120'),
    calReset: $('calReset'),
    readout: $('readout'),
    calMsg: $('calMsg')
  };

  const wctx = el.work.getContext('2d', { willReadFrequently: true });
  const ectx = el.enhanced.getContext('2d');

  const state = {
    stream: null,
    track: null,
    running: false,
    paused: false,
    sizeKey: '',
    avg: { row: null, col: null },
    current: null,   // 採用した方向の解析結果
    axis: 'row',
    readoutMs: loadReadout(),
    lastUi: 0,
    exposure: null,  // { min, max }
    maxDepth: 0,
    wakeLock: null
  };

  el.readout.value = state.readoutMs.toFixed(1);

  /* ---- 保存 ---- */
  function loadReadout() {
    try {
      const v = parseFloat(localStorage.getItem(CONFIG.STORAGE_KEY));
      if (v > 0 && v < 200) return v;
    } catch (e) { /* 使えない環境では初期値 */ }
    return CONFIG.DEFAULT_READOUT_MS;
  }
  function saveReadout(v) {
    state.readoutMs = v;
    el.readout.value = v.toFixed(1);
    try { localStorage.setItem(CONFIG.STORAGE_KEY, String(v)); } catch (e) { /* ignore */ }
  }

  /* ---- お知らせ ---- */
  function showNotice(text, isError) {
    el.notice.textContent = text;
    el.notice.classList.toggle('error', !!isError);
    el.notice.hidden = false;
  }
  function hideNotice() { el.notice.hidden = true; }

  /* ---- 画面を消さない ---- */
  async function lockScreen() {
    try {
      if (navigator.wakeLock && !state.wakeLock) {
        state.wakeLock = await navigator.wakeLock.request('screen');
        state.wakeLock.addEventListener('release', () => { state.wakeLock = null; });
      }
    } catch (e) { /* 非対応・拒否は無視 */ }
  }
  function unlockScreen() {
    if (state.wakeLock) state.wakeLock.release().catch(() => {});
    state.wakeLock = null;
  }

  function resetMeasurement() {
    state.avg = { row: null, col: null };
    state.maxDepth = 0;
    state.current = null;
    el.mMax.textContent = '—';
  }

  /* ---- カメラ ---- */
  async function startCamera() {
    hideNotice();
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      showNotice('このブラウザはカメラに対応していません。', true);
      return;
    }
    if (!window.isSecureContext) {
      showNotice('カメラは https か localhost で開いたときだけ使えます。', true);
      return;
    }
    try {
      state.stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {
          facingMode: { ideal: 'environment' },
          width: { ideal: 1280 },
          height: { ideal: 720 },
          frameRate: { ideal: 30 }
        }
      });
    } catch (err) {
      const name = err && err.name;
      if (name === 'NotAllowedError') showNotice('カメラの使用が許可されませんでした。ブラウザの設定で許可してください。', true);
      else if (name === 'NotFoundError') showNotice('カメラが見つかりません。', true);
      else showNotice('カメラを開始できませんでした：' + (err && err.message ? err.message : name), true);
      return;
    }

    state.track = state.stream.getVideoTracks()[0];
    el.video.srcObject = state.stream;
    try { await el.video.play(); } catch (e) { /* 自動再生制限は muted なので通常起きない */ }

    state.running = true;
    state.paused = false;
    state.sizeKey = '';
    resetMeasurement();
    lockScreen();
    el.placeholder.hidden = true;
    el.enhanced.hidden = false;
    el.startBtn.textContent = 'カメラを停止';
    el.startBtn.classList.remove('primary');
    el.pauseBtn.disabled = false;
    el.resetBtn.disabled = false;
    el.pauseBtn.textContent = '一時停止';

    setupExposure();
    scheduleFrame();
  }

  function stopCamera() {
    state.running = false;
    if (state.stream) state.stream.getTracks().forEach((t) => t.stop());
    state.stream = null;
    state.track = null;
    el.video.srcObject = null;
    el.placeholder.hidden = false;
    el.enhanced.hidden = true;
    el.exposureBox.hidden = true;
    el.startBtn.textContent = 'カメラを開始';
    el.startBtn.classList.add('primary');
    el.pauseBtn.disabled = true;
    el.resetBtn.disabled = true;
    el.pauseBtn.textContent = '一時停止';
    unlockScreen();
  }

  /* ---- シャッター速度（対応端末のみ） ---- */
  function setupExposure() {
    const track = state.track;
    const caps = track && track.getCapabilities ? track.getCapabilities() : {};
    const et = caps.exposureTime;
    const modes = caps.exposureMode || [];
    if (!et || !modes.includes('manual') || !(et.max > et.min)) {
      el.exposureBox.hidden = true;
      state.exposure = null;
      showNotice('この端末ではシャッター速度を変更できません。縞が見えにくいときは、照明に照らされた白い紙や壁に近づけてください。');
      return;
    }
    const min = Math.max(et.min, 1e-3);
    const max = Math.min(et.max, 333); // 1/30秒まで（単位は100マイクロ秒）
    state.exposure = { min, max, iso: caps.iso || null };
    el.exposureBox.hidden = false;

    // 初期値は 1/1000 秒（=10）付近
    el.exposure.value = String(Math.round(valueToSlider(Math.min(Math.max(10, min), max))));
    applyExposure();
  }

  function sliderToValue(s) {
    const { min, max } = state.exposure;
    const t = s / 1000;
    return Math.exp(Math.log(min) + t * (Math.log(max) - Math.log(min)));
  }
  function valueToSlider(v) {
    const { min, max } = state.exposure;
    return ((Math.log(v) - Math.log(min)) / (Math.log(max) - Math.log(min))) * 1000;
  }

  async function applyExposure() {
    if (!state.track || !state.exposure) return;
    const v = sliderToValue(Number(el.exposure.value));
    const seconds = v * 1e-4;
    el.exposureLabel.textContent = seconds > 0 ? '1/' + Math.round(1 / seconds) + ' 秒' : '—';

    const base = { exposureMode: 'manual', exposureTime: v };
    const iso = state.exposure.iso;
    try {
      if (iso && iso.max) {
        // 暗くなりすぎないよう感度を上げる
        await state.track.applyConstraints({ advanced: [{ ...base, iso: Math.min(iso.max, 1600) }] });
      } else {
        await state.track.applyConstraints({ advanced: [base] });
      }
    } catch (e) {
      try { await state.track.applyConstraints({ advanced: [base] }); } catch (e2) { /* 非対応 */ }
    }
    resetMeasurement();
  }

  /* ---- フレーム処理 ---- */
  function scheduleFrame() {
    if (!state.running) return;
    if (el.video.requestVideoFrameCallback) el.video.requestVideoFrameCallback(onFrame);
    else requestAnimationFrame(onFrame);
  }

  function onFrame() {
    if (!state.running) return;
    if (!state.paused) processFrame();
    scheduleFrame();
  }

  function processFrame() {
    const vw = el.video.videoWidth;
    const vh = el.video.videoHeight;
    if (!vw || !vh) return;

    const scale = Math.min(1, CONFIG.MAX_SIDE / Math.max(vw, vh));
    const w = Math.max(16, Math.round(vw * scale));
    const h = Math.max(16, Math.round(vh * scale));
    const key = w + 'x' + h;
    if (key !== state.sizeKey) {
      state.sizeKey = key;
      el.work.width = w;
      el.work.height = h;
      state.avg = { row: null, col: null };
    }

    wctx.drawImage(el.video, 0, 0, w, h);
    const data = wctx.getImageData(0, 0, w, h).data;

    // 行の平均は中央60%の列、列の平均は中央60%の行で計算（端の暗さを避ける）
    const x0 = Math.floor(w * 0.2), x1 = Math.ceil(w * 0.8);
    const y0 = Math.floor(h * 0.2), y1 = Math.ceil(h * 0.8);
    const rows = new Float32Array(h);
    const cols = new Float32Array(w);
    for (let y = 0; y < h; y++) {
      const inY = y >= y0 && y < y1;
      let p = y * w * 4;
      for (let x = 0; x < w; x++, p += 4) {
        const l = 0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2];
        if (x >= x0 && x < x1) rows[y] += l;
        if (inY) cols[x] += l;
      }
    }
    const nx = x1 - x0, ny = y1 - y0;
    for (let y = 0; y < h; y++) rows[y] /= nx;
    for (let x = 0; x < w; x++) cols[x] /= ny;

    const r = analyzeSignal(rows, state.avg.row);
    const c = analyzeSignal(cols, state.avg.col);
    state.avg.row = r.avg;
    state.avg.col = c.avg;

    // 縞が強く出ている方向を採用
    const score = (x) => (x.snr >= CONFIG.SNR_DETECT ? x.snr * x.depth : 0);
    const useCol = score(c) > score(r);
    state.axis = useCol ? 'col' : 'row';
    state.current = useCol ? c : r;

    drawEnhanced(state.current, state.axis, w, h);

    const now = performance.now();
    if (now - state.lastUi > CONFIG.UI_INTERVAL_MS) {
      state.lastUi = now;
      updateUi();
    }
  }

  /* ---- 表示 ---- */
  function drawEnhanced(res, axis, w, h) {
    const W = 64;
    const H = Math.max(16, Math.round((W * h) / w));
    if (el.enhanced.width !== W || el.enhanced.height !== H) {
      el.enhanced.width = W;
      el.enhanced.height = H;
    }
    const d = res.detrended;
    let maxAbs = 1e-6;
    for (let i = 0; i < d.length; i++) maxAbs = Math.max(maxAbs, Math.abs(d[i]));
    // ノイズしかないときに縞が出たように見えないよう、最低の幅を持たせる
    maxAbs = Math.max(maxAbs, res.mean * 0.02, 1);

    const img = ectx.createImageData(W, H);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const i = axis === 'row'
          ? Math.min(d.length - 1, Math.floor((y / H) * d.length))
          : Math.min(d.length - 1, Math.floor((x / W) * d.length));
        const v = Math.max(0, Math.min(255, 128 + (d[i] / maxAbs) * 127));
        const p = (y * W + x) * 4;
        img.data[p] = img.data[p + 1] = img.data[p + 2] = v;
        img.data[p + 3] = 255;
      }
    }
    ectx.putImageData(img, 0, 0);
  }

  function setupCanvas(canvas) {
    const dpr = window.devicePixelRatio || 1;
    const cw = Math.round(canvas.clientWidth * dpr);
    const ch = Math.round(canvas.clientHeight * dpr);
    if (canvas.width !== cw || canvas.height !== ch) {
      canvas.width = cw;
      canvas.height = ch;
    }
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, canvas.clientWidth, canvas.clientHeight);
    return { ctx, w: canvas.clientWidth, h: canvas.clientHeight };
  }

  function drawProfile(res) {
    const { ctx, w, h } = setupCanvas(el.profile);
    const d = res.detrended;
    let maxAbs = Math.max(res.mean * 0.02, 1);
    for (let i = 0; i < d.length; i++) maxAbs = Math.max(maxAbs, Math.abs(d[i]));

    ctx.strokeStyle = '#2c333d';
    ctx.beginPath();
    ctx.moveTo(0, h / 2);
    ctx.lineTo(w, h / 2);
    ctx.stroke();

    ctx.strokeStyle = '#4da3ff';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    for (let i = 0; i < d.length; i++) {
      const x = (i / (d.length - 1)) * w;
      const y = h / 2 - (d[i] / maxAbs) * (h / 2 - 6);
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }

  function drawSpectrum(res, status) {
    const { ctx, w, h } = setupCanvas(el.spectrum);
    const { avg, kMin, kMax } = res;
    let maxA = 1e-9;
    for (let k = kMin; k <= kMax; k++) maxA = Math.max(maxA, Math.sqrt(avg[k]));
    const n = kMax - kMin + 1;
    const bw = w / n;
    const top = 16, bottom = 18;
    const ph = h - top - bottom;

    for (let k = kMin; k <= kMax; k++) {
      const a = Math.sqrt(avg[k]) / maxA;
      const x = (k - kMin) * bw;
      const isPeak = k === res.kInt && (status === 'weak' || status === 'strong');
      ctx.fillStyle = isPeak ? (status === 'strong' ? '#ff6b6b' : '#f5c04a') : '#3b4756';
      ctx.fillRect(x, top + ph * (1 - a), Math.max(1, bw - 1), ph * a);
    }

    // ノイズの目安線
    const nl = Math.sqrt(res.median) / maxA;
    ctx.strokeStyle = 'rgba(255,255,255,.25)';
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(0, top + ph * (1 - nl));
    ctx.lineTo(w, top + ph * (1 - nl));
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.fillStyle = '#9aa5b1';
    ctx.font = '11px system-ui, sans-serif';
    ctx.textBaseline = 'bottom';
    ctx.textAlign = 'left';
    ctx.fillText(Math.round(cyclesToHz(kMin, state.readoutMs)) + 'Hz', 2, h - 2);
    ctx.textAlign = 'right';
    ctx.fillText(Math.round(cyclesToHz(kMax, state.readoutMs)) + 'Hz', w - 2, h - 2);

    if (status === 'weak' || status === 'strong') {
      const px = (res.kInt - kMin + 0.5) * bw;
      ctx.textAlign = px > w * 0.7 ? 'right' : 'left';
      ctx.textBaseline = 'top';
      ctx.fillStyle = '#e9edf2';
      ctx.fillText('約' + Math.round(cyclesToHz(res.kPeak, state.readoutMs)) + 'Hz', px + (px > w * 0.7 ? -4 : 4), 2);
    }
  }

  function setVerdict(cls, title, sub) {
    el.verdict.className = 'verdict ' + cls;
    el.verdictTitle.textContent = title;
    el.verdictSub.textContent = sub;
  }

  function updateUi() {
    const res = state.current;
    if (!res) return;
    const status = classify(res);
    const hz = cyclesToHz(res.kPeak, state.readoutMs);
    const detected = status === 'weak' || status === 'strong';
    const dirText = state.axis === 'row' ? '横縞' : '縦縞';
    if (detected && res.depth > state.maxDepth) state.maxDepth = res.depth;

    switch (status) {
      case 'dark':
        setVerdict('idle', '暗すぎます', '照明に照らされた明るい面を映してください');
        break;
      case 'saturated':
        setVerdict('idle', '明るすぎます', '照明から少し離すか、白い壁を映してください');
        break;
      case 'none':
        setVerdict('ok', 'チラつきは検出されません', '縞模様は見つかりませんでした');
        break;
      case 'weak':
        setVerdict('warn', '弱いチラつきあり', dirText + 'が少し出ています');
        break;
      case 'strong':
        setVerdict('bad', 'チラつきあり', dirText + 'がはっきり出ています');
        break;
    }

    el.mFreq.textContent = detected ? '約 ' + Math.round(hz) + ' Hz' : '—';
    el.mDepth.textContent = (res.dark || res.saturated) ? '—' : (res.depth * 100).toFixed(1) + ' %';
    el.mCycles.textContent = detected ? res.kPeak.toFixed(1) + ' 本' : '—';
    el.mSnr.textContent = (res.dark || res.saturated) ? '—' : res.snr.toFixed(1) + ' 倍';
    el.mMax.textContent = state.maxDepth > 0 ? (state.maxDepth * 100).toFixed(1) + ' %' : '—';
    el.mLevel.textContent = Math.round((res.mean / 255) * 100) + ' %';

    let hint = '';
    if (detected) {
      if (Math.abs(hz - 100) / 100 < 0.12) hint = '100Hz付近です。東日本の電源（50Hz）由来のチラつきと考えられます。';
      else if (Math.abs(hz - 120) / 120 < 0.12) hint = '120Hz付近です。西日本の電源（60Hz）由来のチラつきと考えられます。';
      else if (hz > 300) hint = '高い周波数です。LEDの調光（PWM）によるチラつきの可能性があります。';
      else hint = '周波数は目安です。「周波数の校正」をすると精度が上がります。';
    } else if (status === 'none') {
      hint = 'シャッター速度を変えられる端末では、速くすると検出しやすくなります。';
    }
    el.hint.textContent = hint;

    drawProfile(res);
    drawSpectrum(res, status);
  }

  /* ---- 校正 ---- */
  function calibrate(targetHz) {
    const res = state.current;
    const status = classify(res);
    if (!res || (status !== 'weak' && status !== 'strong')) {
      el.calMsg.textContent = 'チラつきが検出されている状態で押してください。';
      return;
    }
    const ms = (res.kPeak / targetHz) * 1000;
    if (!(ms > 1 && ms < 200)) {
      el.calMsg.textContent = '校正できませんでした（値が範囲外です）。';
      return;
    }
    saveReadout(ms);
    el.calMsg.textContent = targetHz + 'Hzとして校正しました（読み取り時間 ' + ms.toFixed(1) + ' ms）。';
    updateUi();
  }

  /* ---- イベント ---- */
  el.startBtn.addEventListener('click', () => {
    if (state.running) stopCamera(); else startCamera();
  });
  el.pauseBtn.addEventListener('click', () => {
    state.paused = !state.paused;
    el.pauseBtn.textContent = state.paused ? '再開' : '一時停止';
    if (state.paused) el.video.pause(); else el.video.play().catch(() => {});
  });
  el.exposure.addEventListener('input', applyExposure);
  el.cal100.addEventListener('click', () => calibrate(100));
  el.cal120.addEventListener('click', () => calibrate(120));
  el.calReset.addEventListener('click', () => {
    saveReadout(CONFIG.DEFAULT_READOUT_MS);
    el.calMsg.textContent = '初期値に戻しました。';
  });
  el.readout.addEventListener('change', () => {
    const v = parseFloat(el.readout.value);
    if (v > 0 && v < 200) {
      saveReadout(v);
      el.calMsg.textContent = '読み取り時間を ' + v.toFixed(1) + ' ms にしました。';
    } else {
      el.readout.value = state.readoutMs.toFixed(1);
    }
  });
  el.resetBtn.addEventListener('click', () => {
    resetMeasurement();
    el.hint.textContent = '測り直しています…';
  });
  window.addEventListener('pagehide', stopCamera);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && state.running) {
      stopCamera();
      showNotice('画面を離れたためカメラを止めました。「カメラを開始」で再開できます。');
    }
  });
}

if (typeof document !== 'undefined') {
  document.addEventListener('DOMContentLoaded', init);
}
if (typeof module !== 'undefined' && module.exports) {
  module.exports = { analyzeSignal, classify, cyclesToHz, CONFIG };
}
