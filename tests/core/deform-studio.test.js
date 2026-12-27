/* デフォルメ工房の計算の試験(docs/design/deform-studio.md の T-01〜T-04) */
const a = require('assert');
const C = require('../../tools/deform-studio/deform-studio-core');

/* 幅 w・高さ h の画像を、色を返す関数から作る */
function imageOf(w, h, colorAt) {
  const px = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const c = colorAt(x, y);
      px.set([c[0], c[1], c[2], c.length > 3 ? c[3] : 255], (y * w + x) * 4);
    }
  return px;
}
/* ラベルの境い目(右か下が違う)の数 */
function bordersOf(labels, w, h) {
  let n = 0;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const p = y * w + x;
      if (x + 1 < w && labels[p] !== labels[p + 1]) n++;
      if (y + 1 < h && labels[p] !== labels[p + w]) n++;
    }
  return n;
}

/* T-01 色の変換・減色・統合 */
[
  [0, 0, 0],
  [255, 255, 255],
  [200, 40, 90],
  [12, 180, 240],
].forEach((c) => {
  const back = C.rgbOf(...C.oklabOf(...c));
  back.forEach((v, i) =>
    a.ok(Math.abs(v - c[i]) < 0.5, `OKLab の往復 ${c} → ${back.map(Math.round)}`),
  );
});
{
  const w = 60,
    h = 40,
    px = imageOf(w, h, (x, y) => (x < 20 ? [220, 30, 30] : x < 40 ? [30, 200, 60] : [40, 60, 220])),
    lab = new Float32Array(w * h * 3),
    alpha = new Uint8Array(w * h).fill(255);
  for (let p = 0; p < w * h; p++)
    lab.set(C.oklabOf(px[p * 4], px[p * 4 + 1], px[p * 4 + 2]), p * 3);
  const q = C.quantizedOf(lab, alpha, 3);
  a.strictEqual(q.palette.length, 3, '3 色に減らす');
  a.strictEqual(new Set(q.labels).size, 3, '3 つの面');
}
{
  /* 1 画素の点は、近い色の大きな面に混ざる(面積の上限は長辺 640 換算なので、幅 640 で試す) */
  const w = 640,
    h = 20,
    alpha = new Uint8Array(w * h).fill(255),
    lab = new Float32Array(w * h * 3),
    dotted = imageOf(w, h, (x, y) =>
      x === 10 && y === 10 ? [235, 60, 40] : x < 320 ? [220, 30, 30] : [40, 60, 220],
    );
  for (let p = 0; p < w * h; p++)
    lab.set(C.oklabOf(dotted[p * 4], dotted[p * 4 + 1], dotted[p * 4 + 2]), p * 3);
  const q2 = C.quantizedOf(lab, alpha, 3);
  a.notStrictEqual(q2.labels[10 * w + 10], q2.labels[10 * w + 5], '減色では点が残る');
  const m = C.mergedOf(q2.labels, q2.palette, lab, w, h, { area: 60, mergeColor: 13, edge: 55 });
  a.strictEqual(m.labels[10 * w + 10], m.labels[10 * w + 5], '統合で点が消える');
  a.ok(m.merged >= 1, '統合した数');
  const kept = C.mergedOf(q2.labels, q2.palette, lab, w, h, { area: 0, mergeColor: 13, edge: 55 });
  a.notStrictEqual(kept.labels[10 * w + 10], kept.labels[10 * w + 5], '面積 0 では統合しない');
}

/* T-02 形の単純化 */
{
  const w = 80,
    h = 80,
    labels = new Int32Array(w * h);
  /* ぎざぎざの境い目(縦の境が 1 画素ずつ左右に揺れる)と、細い横線(1 画素) */
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) labels[y * w + x] = x < 40 + (y % 2 ? 2 : -2) ? 0 : 1;
  for (let x = 5; x < 35; x++) labels[60 * w + x] = 1;
  const same = C.simplifiedOf(labels, 2, w, h, 0);
  a.deepStrictEqual(Array.from(same.labels), Array.from(labels), '0 では変わらない');
  a.ok(
    same.mix.every((v) => v === 0),
    '0 では混ぜない',
  );
  const simple = C.simplifiedOf(labels, 2, w, h, 6);
  a.ok(bordersOf(simple.labels, w, h) < bordersOf(labels, w, h) / 2, '境い目がなめらかになる');
  a.strictEqual(simple.labels[60 * w + 20], 0, '細い線が消える');
  /* 斜めの境い目では、境い目にかかる画素で 2 色を混ぜる(画素の境に沿った縦の境い目では混ぜない) */
  const slanted = Int32Array.from(labels, (_, p) =>
    p % w < Math.floor(p / w) * 0.37 + 20 ? 0 : 1,
  );
  a.ok(
    C.simplifiedOf(slanted, 2, w, h, 6).mix.some((v) => v > 0.2),
    '斜めの境い目で 2 色を混ぜる',
  );
  a.ok(
    simple.mix.every((v) => v <= 0.5),
    '混ぜるのは半分まで',
  );
  const transparent = Int32Array.from(labels, (v, p) => (p % w < 3 ? -1 : v));
  a.strictEqual(C.simplifiedOf(transparent, 2, w, h, 6).labels[w], -1, '透明な所はそのまま');
}

/* T-03 切れ目の補完・形状近似・線 */
{
  const G = require('../../tools/deform-studio/deform-studio-geometry');
  const FIT = {
    strength: 50,
    smoothing: 2,
    corner: 35,
    minLength: 10,
    lineError: 1.5,
    arcError: 2,
    curveError: 1,
    lineBias: 80,
    arcBias: 70,
    join: 80,
  };

  /* 横の細線(1 画素)が 2 画素切れている。幅 2 までなら補い、0 なら補わない */
  const w = 30,
    h = 9,
    line = new Int32Array(w * h).map((_, p) =>
      Math.floor(p / w) === 4 && (p % w < 12 || p % w > 13) ? 1 : 0,
    ),
    mask = new Uint8Array(w * h);
  const bridged = G.bridgedOf(line, w, h, mask, 2);
  a.deepStrictEqual(
    bridged.changed.sort((x, y) => x - y),
    [4 * w + 12, 4 * w + 13],
    '切れ目を補う',
  );
  a.strictEqual(G.bridgedOf(line, w, h, mask, 0).changed.length, 0, '0 では補わない');
  a.strictEqual(G.bridgedOf(line, w, h, mask, 1).changed.length, 0, '幅を超える切れ目は補わない');

  /* 直線の上の点は直線に、円の上の点は円弧に合う */
  const straight = Array.from({ length: 21 }, (_, i) => ({ x: i, y: 0.5 * i }));
  a.strictEqual(G.fittedPieceOf(straight, 0, 20, 0, 0.1).path.length, 2, '直線は 2 点');
  const round = Array.from({ length: 21 }, (_, i) => ({
    x: 10 * Math.cos((i / 20) * Math.PI),
    y: 10 * Math.sin((i / 20) * Math.PI),
  }));
  a.strictEqual(G.fittedPieceOf(round, 0, 20, 0, 0.5), null, '半円は直線に合わない');
  const arc = G.fittedPieceOf(round, 0, 20, 1, 0.2);
  a.ok(arc && arc.error < 0.01, '半円は円弧に合う');

  /* 円の面を描き直すと、線は 1 本で閉じ、角は無く、色は 2 色の間で混ざる */
  const W = 60,
    H = 60,
    disc = new Int32Array(W * H).map((_, p) =>
      Math.hypot((p % W) + 0.5 - 30, Math.floor(p / W) + 0.5 - 30) < 18 ? 1 : 0,
    ),
    rgb = [
      [255, 255, 255],
      [0, 0, 0],
    ],
    alpha = new Uint8Array(W * H).fill(255);
  const fit = G.reconstructedOf(disc, W, H, new Uint8Array(W * H), rgb, alpha, FIT, []);
  a.strictEqual(fit.strokes.length, 1, '線は 1 本');
  const path = fit.strokes[0].path;
  a.ok(
    Math.hypot(path[0].x - path[path.length - 1].x, path[0].y - path[path.length - 1].y) < 1e-9,
    '線は閉じる',
  );
  a.strictEqual(fit.cornerCount, 0, '円に角は無い');
  a.ok(
    path.every((q) => Math.abs(Math.hypot(q.x - 30, q.y - 30) - 18) < 1.2),
    '線は円の上',
  );
  a.ok(
    fit.pixels.some((v, i) => i % 4 === 0 && v > 20 && v < 235),
    '境い目で色が混ざる',
  );
  a.deepStrictEqual(Array.from(fit.pixels.slice(0, 4)), [255, 255, 255, 255], '外は白');

  /* 線のなめらかさ: 角を切ると点が増え、両端は動かず、折れ曲がりが小さくなる */
  const zigzag = [
    { x: 0, y: 0 },
    { x: 10, y: 10 },
    { x: 20, y: 0 },
    { x: 30, y: 10 },
  ];
  const rounded = G.roundedOf(zigzag, false);
  a.strictEqual(rounded.length, 6, '角を切ると点が増える(両端と、内側の辺ごとに 2 つ)');
  a.deepStrictEqual(
    [rounded[0], rounded[rounded.length - 1]],
    [zigzag[0], zigzag[3]],
    '両端は動かない',
  );
  const sharpest = (path) =>
    Math.max(
      ...path.slice(1, -1).map((q, i) => {
        const p0 = path[i],
          p2 = path[i + 2];
        return Math.abs(Math.atan2(q.y - p0.y, q.x - p0.x) - Math.atan2(p2.y - q.y, p2.x - q.x));
      }),
    );
  a.ok(sharpest(rounded) < sharpest(zigzag), '折れ曲がりが小さくなる');
  const ring = G.roundedOf(
    [
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 10, y: 10 },
      { x: 0, y: 0 },
    ],
    true,
  );
  a.deepStrictEqual(ring[0], ring[ring.length - 1], '閉じた線は閉じたまま');
  const smooth = G.reconstructedOf(
    disc,
    W,
    H,
    new Uint8Array(W * H),
    rgb,
    alpha,
    Object.assign({}, FIT, { curve: 100 }),
    [],
  );
  a.strictEqual(smooth.strokes.length, 1, 'なめらかにしても線は 1 本');
  a.ok(
    smooth.strokes[0].path.every((q) => Math.abs(Math.hypot(q.x - 30, q.y - 30) - 18) < 1.2),
    'なめらかにしても線は円の上',
  );

  /* 線を塗る: 縦の線分(x = 10)を太さ 4 で塗ると、中心が 2 以内の 4 列が塗られる */
  const stroked = G.strokedOf(
    [
      {
        path: [
          { x: 10, y: 0 },
          { x: 10, y: 20 },
        ],
      },
    ],
    20,
    20,
    4,
  );
  const row = Array.from({ length: 20 }, (_, x) => stroked.cover[10 * 20 + x]);
  a.deepStrictEqual(
    row.map((v) => (v === 1 ? 1 : 0)).join(''),
    '00000000111100000000',
    `太さ 4(${row})`,
  );
  a.ok(row[7] === 0 && row[12] === 0, '外は塗らない');
}

{
  /* 2 色の画像で、線の太さを数える(長辺 640 換算なので、幅 640 で 1 画素 = 1) */
  const W = 640,
    H = 8,
    px = imageOf(W, H, (x) => (x < 320 ? [240, 230, 210] : [30, 50, 90])),
    settings = {
      bilateral: false,
      colors: 2,
      area: 0,
      mergeColor: 13,
      edge: 55,
      simplify: 0,
      lineColor: 'ink',
      gap: 0,
      strength: 50,
      smoothing: 2,
      corner: 35,
      minLength: 10,
      lineError: 1.5,
      arcError: 2,
      curveError: 1,
      lineBias: 80,
      arcBias: 70,
      join: 80,
    };
  const darkAt = (out) => {
    let n = 0;
    for (let x = 0; x < W; x++) if (out[(4 * W + x) * 4] < 60 && out[(4 * W + x) * 4 + 2] < 60) n++;
    return n;
  };
  const thick = C.processImage(px, W, H, Object.assign({ line: 6 }, settings)).pixels;
  const thin = C.processImage(px, W, H, Object.assign({ line: 2 }, settings)).pixels;
  const noLine = C.processImage(px, W, H, Object.assign({ line: 0 }, settings)).pixels;
  a.strictEqual(darkAt(thin), 2, `線の太さ 2(${darkAt(thin)})`);
  a.strictEqual(darkAt(thick), 6, `線の太さ 6(${darkAt(thick)})`);
  a.strictEqual(darkAt(noLine), 0, '線の太さ 0 は線が無い');
  const dark = C.processImage(
    px,
    W,
    H,
    Object.assign({}, settings, { line: 6, lineColor: 'dark' }),
  ).pixels;
  const i = (4 * W + 320) * 4;
  a.ok(dark[i + 2] > dark[i] + 10, `面の濃い色の線は青みが残る(${dark.slice(i, i + 3)})`);
}

/* T-04 ゆがみ */
{
  const w = 101,
    h = 101,
    /* 中心からの距離で白黒の輪 */
    px = imageOf(w, h, (x, y) =>
      Math.floor(Math.hypot(x - 50, y - 50) / 6) % 2 ? [0, 0, 0] : [255, 255, 255],
    );
  const ringAt = (out, x) => out[(50 * w + x) * 4];
  const firstBlack = (out) => {
    for (let x = 50; x < w; x++) if (ringAt(out, x) < 128) return x - 50;
    return -1;
  };
  a.strictEqual(firstBlack(px), 6, '元の最初の黒い輪は 6');
  const big = C.warpedOf(px, w, h, [{ x: 0.5, y: 0.5, radius: 0.4, strength: 0.6 }]);
  const small = C.warpedOf(px, w, h, [{ x: 0.5, y: 0.5, radius: 0.4, strength: -0.8 }]);
  a.ok(firstBlack(big) > 6, `大きくで広がる(${firstBlack(big)})`);
  a.ok(firstBlack(small) < 6, `小さくで縮む(${firstBlack(small)})`);
  a.deepStrictEqual(
    Array.from(big.slice(0, 4)),
    Array.from(px.slice(0, 4)),
    '範囲の外は変わらない',
  );
  a.deepStrictEqual(C.warpedOf(px, w, h, []), px, 'ゆがみが無ければそのまま');
  const tooStrong = C.warpedOf(px, w, h, [{ x: 0.5, y: 0.5, radius: 0.4, strength: 5 }]);
  a.deepStrictEqual(
    tooStrong,
    C.warpedOf(px, w, h, [{ x: 0.5, y: 0.5, radius: 0.4, strength: 0.7 }]),
    '強さは 0.7 まで',
  );
  /* 2 つ置くと、後に置いた物が先の結果をゆがめる(順番で結果が変わる) */
  const p1 = { x: 0.3, y: 0.5, radius: 0.3, strength: 0.6 },
    p2 = { x: 0.45, y: 0.5, radius: 0.3, strength: -0.8 };
  const both = C.warpedOf(px, w, h, [p1, p2]);
  const steps = C.warpedOf(C.warpedOf(px, w, h, [p1]), w, h, [p2]);
  let diff = 0;
  for (let k = 0; k < both.length; k++) diff = Math.max(diff, Math.abs(both[k] - steps[k]));
  a.ok(diff < 130, `置いた順に重ねた結果と同じ(画素の補間の差だけ: ${diff})`);
  a.notDeepStrictEqual(both, C.warpedOf(px, w, h, [p2, p1]), '順番を変えると結果も変わる');

  /* ゆがみで透明との境を補間しても、見えている色と透明度を保つ */
  const points = [{ x: 0, y: 0.5, radius: 1, strength: -0.8 }];
  const settings = { points, colors: 2, bilateral: false, area: 0, simplify: 0, line: 0 };
  for (const hidden of [0, 255]) {
    const edge = imageOf(2, 1, (x) => (x === 0 ? [32, 96, 160] : [hidden, hidden, hidden, 0]));
    const { pixels } = C.processImage(edge, 2, 1, settings);
    a.deepStrictEqual(Array.from(pixels), [32, 96, 160, 198, 0, 0, 0, 0]);
  }
  const partial = imageOf(2, 1, (x) => (x === 0 ? [0, 0, 0] : [255, 0, 0, 128]));
  a.deepStrictEqual(
    Array.from(C.warpedOf(partial, 2, 1, points).slice(0, 4)),
    [32, 0, 0, 226],
    '半透明な色はアルファの割合で混ぜる',
  );
}
