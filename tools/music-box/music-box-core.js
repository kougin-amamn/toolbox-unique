/* オルゴールの計算(window.MusicBoxCore / Node)。紙のカードの穴・櫛歯を通る穴・ハンドルの角度・歯の音。画面は持たない */
(function (root) {
  'use strict';

  const ROWS = 128, // 1枚の行数。1行が8分音符1つ分
    TEETH = 15,
    ROWS_PER_TURN = 8,
    PLUCK_GAP = 0.12; // 弾いた歯が、もう一度鳴れるようになるまでの秒
  /* ます目の状態。0 無し・1 穴・2 テープ・3 テープの上から開けた穴。NEXT は、タップした後の状態 */
  const NEXT = { 0: '1', 1: '2', 2: '3', 3: '2' };
  const isHole = (cell) => cell === '1' || cell === '3';

  function createCard(id, name) {
    return { id, name, rows: Array(ROWS).fill('0'.repeat(TEETH)) };
  }

  /* ます目を次の状態にした新しいカードを返す(元のカードは変えない) */
  function toggleCell(card, row, tooth) {
    const rows = card.rows.slice();
    const line = rows[row];
    rows[row] = line.slice(0, tooth) + NEXT[line[tooth]] + line.slice(tooth + 1);
    return { ...card, rows };
  }

  /* 紙が from から to(行。小数)へ動く間に通る穴を、通る順に返す。始点は含めず終点を含めるので、
     続けて呼んでも二重に鳴らない。ratio は動きの中の位置(0〜1) */
  function crossingsOf(card, from, to) {
    const found = [];
    if (from === to) return found;
    const isForward = to > from;
    const end = isForward ? Math.min(ROWS - 1, Math.floor(to)) : Math.max(0, Math.ceil(to));
    let row = isForward
      ? Math.max(0, Math.floor(from) + 1)
      : Math.min(ROWS - 1, Math.ceil(from) - 1);
    for (; isForward ? row <= end : row >= end; row += isForward ? 1 : -1)
      for (let tooth = 0; tooth < TEETH; tooth++)
        if (isHole(card.rows[row][tooth]))
          found.push({ row, tooth, ratio: (row - from) / (to - from) });
    return found;
  }

  function canPluck(lastTime, time) {
    return lastTime === null || time - lastTime >= PLUCK_GAP;
  }

  /* 2つの角度(度)の差を −180〜180 で返す。一周の境目で飛ばない */
  function turnOf(before, after) {
    return ((((after - before + 180) % 360) + 360) % 360) - 180;
  }

  /* 保存した物を確かめて返す。形が違えば null */
  function parseCard(value) {
    const isCard =
      value &&
      typeof value.id === 'string' &&
      typeof value.name === 'string' &&
      Array.isArray(value.rows) &&
      value.rows.length === ROWS &&
      value.rows.every((row) => typeof row === 'string' && /^[0-3]{15}$/.test(row));
    return isCard ? { id: value.id, name: value.name, rows: value.rows } : null;
  }

  /* localStorage の文を読む。JSON でない・版が違う・カードが1枚でも壊れている時は null */
  function parseSave(text) {
    let value;
    try {
      value = JSON.parse(text);
    } catch (e) {
      return null;
    }
    if (!value || value.version !== 1 || !Array.isArray(value.cards)) return null;
    const cards = value.cards.map(parseCard);
    const { current, volume, guide } = value;
    const isGood =
      cards.every(Boolean) &&
      typeof current === 'string' &&
      volume >= 0 &&
      volume <= 100 &&
      Number.isInteger(guide);
    return isGood ? { cards, current, volume: Number(volume), guide } : null;
  }

  /* 歯の高さ(Hz)。C5 から2オクターブの幹音。手作りの歯らしく、歯ごとに最大 2.5 セントずらす(いつも同じずれ) */
  const SCALE = [0, 2, 4, 5, 7, 9, 11];
  function frequencyOf(tooth) {
    const semitones = SCALE[tooth % 7] + 12 * Math.floor(tooth / 7);
    const cents = ((tooth * 7) % 11) / 2 - 2.5;
    return 523.251 * 2 ** ((semitones + cents / 100) / 12);
  }

  /* 歯を1回弾いた音。片側を留めた棒の振動(基音と約 6.27 倍・約 17.55 倍)を、高い成分ほど早く消して足す */
  const PARTIALS = [
    { ratio: 1, gain: 0.62, decay: 1 },
    { ratio: 6.27, gain: 0.16, decay: 5 },
    { ratio: 17.55, gain: 0.05, decay: 16 },
  ];
  const TONE_SECONDS = 3;
  function toneOf(tooth, sampleRate) {
    const tone = new Float32Array(Math.round(TONE_SECONDS * sampleRate));
    const frequency = frequencyOf(tooth);
    const speed = 2.1 + tooth * 0.12 + ((tooth * 5) % 7) * 0.04; // 高い歯ほど早く消える
    for (const { ratio, gain, decay } of PARTIALS) {
      const pitch = frequency * ratio;
      if (pitch > sampleRate * 0.45) continue;
      for (let i = 0; i < tone.length; i++) {
        const t = i / sampleRate;
        tone[i] += gain * Math.exp(-speed * decay * t) * Math.sin(2 * Math.PI * pitch * t);
      }
    }
    return tone;
  }

  root.MusicBoxCore = {
    ROWS,
    TEETH,
    ROWS_PER_TURN,
    PLUCK_GAP,
    isHole,
    createCard,
    toggleCell,
    crossingsOf,
    canPluck,
    turnOf,
    parseCard,
    parseSave,
    frequencyOf,
    toneOf,
  };
  if (typeof module !== 'undefined') module.exports = root.MusicBoxCore;
})(typeof window !== 'undefined' ? window : globalThis);
