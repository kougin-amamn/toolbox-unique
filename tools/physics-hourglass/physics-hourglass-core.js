/* 砂時計の計算(window.HourglassCore / Node)。砂粒の動き(Verlet 積分 + 位置の補正)と、断面の線から回転体を作る計算。画面は持たない */
(function (root) {
  'use strict';

  /* 長さの単位は、器の高さ(TOP〜BOTTOM)を 428 とした値。y は下向きが正で、くびれの中心が CENTER */
  const TOP = 42,
    BOTTOM = 470,
    CENTER = 256,
    MAX_RADIUS = 102,
    NECK_RADIUS = 5.05,
    NECK_LENGTH = 8;
  const STEP_SECONDS = 1 / 30;

  /* 砂の細かさ(細かい順)。size は粒の半径のめやす、flow はくびれを1回の計算で通れる長さで、どの段も直立で約3分で
     落ちるように、実際に落として合わせた。grains は、計算の1粒を画面で何粒の砂に見せるか */
  const LEVELS = [
    { name: 'finest', count: 9400, size: 2, flow: 1, grains: 5 },
    { name: 'fine', count: 7000, size: 2.2, flow: 1.04, grains: 6 },
    { name: 'medium', count: 4800, size: 2.5, flow: 1.03, grains: 9 },
    { name: 'coarse', count: 2200, size: 3.25, flow: 0.97, grains: 16 },
  ];

  const clamp = (value, low, high) => Math.max(low, Math.min(high, value));

  /* 器の内側の半径と傾き。1/4 刻みの表にしておき、間は直線でつなぐ */
  const TABLE_SCALE = 4,
    TABLE_SIZE = 512 * TABLE_SCALE + 2;
  const radiusTable = new Float64Array(TABLE_SIZE),
    slopeTable = new Float64Array(TABLE_SIZE);
  function exactRadiusOf(y) {
    const t = clamp((Math.abs(y - CENTER) - 10) / 204, 0, 1);
    return NECK_RADIUS + (MAX_RADIUS - NECK_RADIUS) * Math.pow(Math.sin((t * Math.PI) / 2), 1.35);
  }
  for (let i = 0; i < TABLE_SIZE; i++) {
    const y = i / TABLE_SCALE;
    radiusTable[i] = exactRadiusOf(y);
    slopeTable[i] = exactRadiusOf(y + 0.5) - exactRadiusOf(y - 0.5);
  }
  function wallRadiusOf(y) {
    const k = clamp(y * TABLE_SCALE, 0, TABLE_SIZE - 2),
      i = k | 0;
    return radiusTable[i] + (radiusTable[i + 1] - radiusTable[i]) * (k - i);
  }
  function wallSlopeOf(y) {
    return slopeTable[clamp(Math.round(y * TABLE_SCALE), 0, TABLE_SIZE - 1)];
  }

  /* 砂時計1つぶんの計算。粒が下の器にたまった状態で始まる */
  function createSimulation(level) {
    const { count, size, flow } = level;
    let x = new Float64Array(count),
      y = new Float64Array(count),
      z = new Float64Array(count),
      oldX = new Float64Array(count),
      oldY = new Float64Array(count),
      oldZ = new Float64Array(count),
      stepY = new Float64Array(count),
      radius = new Float64Array(count),
      passed = new Uint8Array(count),
      id = new Int32Array(count);
    let spareFloat = new Float64Array(count),
      spareByte = new Uint8Array(count),
      spareInt = new Int32Array(count);

    /* 近くの粒だけを調べるための升目。1升は、いちばん大きい粒の直径より少し大きい。周りに1升の余白があるので、
       隣の升は必ず表の中にある */
    const cell = size * 2.25,
      cellsX = Math.ceil((MAX_RADIUS * 2) / cell) + 3,
      cellsY = Math.ceil((BOTTOM - TOP) / cell) + 3,
      layer = cellsX * cellsY,
      start = new Int32Array(layer * cellsX + 1),
      cellOf = new Int32Array(count),
      order = new Int32Array(count),
      /* 手前の4列(それぞれ3升が並ぶ)。残りの向きは相手の升から見るので、1組を1回だけ調べる */
      rows = [cellsX, layer - cellsX, layer, layer + cellsX];

    let released = 0,
      seconds = 0,
      steps = 0,
      settledSeconds = 0,
      resting = false;

    /* 初めの詰め方: 棚に置いてある砂時計と同じく、下の器の底から球を重ねる並びで積む */
    function fill() {
      const spacing = size * 2.105;
      let n = 0,
        floor = 0;
      for (
        let py = BOTTOM - size * 1.25;
        py > CENTER + size && n < count;
        py -= spacing * Math.sqrt(2 / 3)
      ) {
        const limit = wallRadiusOf(py) - size * 1.09;
        let pz = -limit + (floor % 2) * spacing * 0.288675;
        for (let row = 0; pz <= limit && n < count; pz += spacing * 0.8660254, row++) {
          let px = -limit + ((row + floor) % 2) * spacing * 0.5;
          for (; px <= limit && n < count; px += spacing) {
            if (px * px + pz * pz > limit * limit) continue;
            x[n] = oldX[n] = px;
            y[n] = oldY[n] = py;
            z[n] = oldZ[n] = pz;
            radius[n] = size * (0.94 + 0.105 * (((n * 97) % 101) / 100));
            id[n] = n;
            n++;
          }
        }
        floor++;
      }
      if (n !== count) throw new Error('砂粒が器に入りきりません(' + n + ' / ' + count + ')');
      passed.fill(1);
      released = count;
    }

    /* 上下をひっくり返す。水平な軸(axisAngle の向き。ラジアン)で半回転した位置へ粒を移し、動きは止める */
    function flip(axisAngle) {
      const ax = Math.cos(axisAngle),
        az = Math.sin(axisAngle);
      released = 0;
      for (let i = 0; i < count; i++) {
        const along = x[i] * ax + z[i] * az;
        x[i] = oldX[i] = 2 * along * ax - x[i];
        z[i] = oldZ[i] = 2 * along * az - z[i];
        y[i] = oldY[i] = 2 * CENTER - y[i];
        passed[i] = y[i] >= CENTER ? 1 : 0;
        released += passed[i];
      }
      seconds = 0;
      wake();
    }

    /* 壁・底・天井の中へ戻す。くびれを通った粒は、ひっくり返すまで上へ戻さない(細い所で粒どうしが押し合うため) */
    function keepInside(i) {
      const r = radius[i],
        py = y[i];
      let px = x[i],
        pz = z[i],
        ny = clamp(py, TOP + r, BOTTOM - r);
      if (passed[i] && ny < CENTER) {
        ny = CENTER + 0.02;
        oldY[i] = ny;
      }
      const squared = px * px + pz * pz,
        limit = wallRadiusOf(ny) - r;
      if (squared > limit * limit) {
        const distance = Math.sqrt(squared),
          slope = wallSlopeOf(ny),
          push = (distance - limit) / (1 + slope * slope),
          scale = (distance - push) / distance;
        px *= scale;
        pz *= scale;
        ny = clamp(ny + slope * push, TOP + r, BOTTOM - r);
        if (passed[i]) ny = Math.max(CENTER + 0.02, ny);
        const after = Math.sqrt(px * px + pz * pz),
          most = wallRadiusOf(ny) - r;
        if (after > most) {
          px *= most / after;
          pz *= most / after;
        }
        oldX[i] += 0.18 * (px - oldX[i]);
        oldZ[i] += 0.18 * (pz - oldZ[i]);
        oldY[i] += 0.18 * (ny - oldY[i]);
      }
      if (ny !== py) oldY[i] += 0.12 * (ny - oldY[i]);
      x[i] = px;
      y[i] = ny;
      z[i] = pz;
    }

    /* 粒 i と、order の from〜to にある粒を比べる。重なっていたら半分ずつ離し、すべる向きの速さを摩擦で減らす */
    function separate(i, from, to) {
      const ri = radius[i];
      let xi = x[i],
        yi = y[i],
        zi = z[i];
      for (let k = from; k < to; k++) {
        const j = order[k];
        let dx = xi - x[j],
          dy = yi - y[j],
          dz = zi - z[j],
          squared = dx * dx + dy * dy + dz * dz;
        const least = ri + radius[j];
        if (squared >= least * least) continue;
        if (squared < 1e-8) {
          dx = 0.001;
          dy = 0.002;
          dz = 0.003;
          squared = dx * dx + dy * dy + dz * dz;
        }
        const distance = Math.sqrt(squared),
          nx = dx / distance,
          ny = dy / distance,
          nz = dz / distance,
          push = (least - distance) * 0.5;
        xi += nx * push;
        yi += ny * push;
        zi += nz * push;
        x[j] -= nx * push;
        y[j] -= ny * push;
        z[j] -= nz * push;
        let vx = xi - oldX[i] - x[j] + oldX[j],
          vy = yi - oldY[i] - y[j] + oldY[j],
          vz = zi - oldZ[i] - z[j] + oldZ[j];
        const along = vx * nx + vy * ny + vz * nz;
        vx -= along * nx;
        vy -= along * ny;
        vz -= along * nz;
        const sliding = vx * vx + vy * vy + vz * vz;
        if (sliding <= 1e-9) continue;
        const friction = Math.min(0.16, (push * 0.65) / Math.sqrt(sliding));
        oldX[i] += vx * friction;
        oldY[i] += vy * friction;
        oldZ[i] += vz * friction;
        oldX[j] -= vx * friction;
        oldY[j] -= vy * friction;
        oldZ[j] -= vz * friction;
      }
      x[i] = xi;
      y[i] = yi;
      z[i] = zi;
    }

    /* 粒を升ごとに並べた番号の表(order)を作る */
    function sortIntoCells() {
      start.fill(0);
      for (let i = 0; i < count; i++) {
        const c =
          (((x[i] + MAX_RADIUS) / cell) | 0) +
          1 +
          ((((y[i] - TOP) / cell) | 0) + 1) * cellsX +
          ((((z[i] + MAX_RADIUS) / cell) | 0) + 1) * layer;
        cellOf[i] = c;
        start[c + 1]++;
      }
      for (let c = 1; c < start.length; c++) start[c] += start[c - 1];
      for (let i = count - 1; i >= 0; i--) order[--start[cellOf[i] + 1]] = i;
      /* 上の1行で start[c + 1] が升 c の先頭になったので、1つ手前へずらして start[c] を先頭にする */
      start.copyWithin(0, 1);
      start[start.length - 1] = count;
    }

    /* 近くの粒がメモリの上でも近くに並ぶように、ときどき粒そのものを並べ替える(読み出しが速くなる) */
    function reorder() {
      const moveFloat = (values) => {
        for (let k = 0; k < count; k++) spareFloat[k] = values[order[k]];
        const free = spareFloat;
        spareFloat = values;
        return free;
      };
      x = moveFloat(x);
      y = moveFloat(y);
      z = moveFloat(z);
      oldX = moveFloat(oldX);
      oldY = moveFloat(oldY);
      oldZ = moveFloat(oldZ);
      stepY = moveFloat(stepY);
      radius = moveFloat(radius);
      for (let k = 0; k < count; k++) {
        spareByte[k] = passed[order[k]];
        spareInt[k] = id[order[k]];
      }
      [passed, spareByte] = [spareByte, passed];
      [id, spareInt] = [spareInt, id];
      for (let k = 0; k < count; k++) order[k] = k;
    }

    function separateAll() {
      for (let c = 0; c < start.length - 1; c++) {
        const first = start[c],
          end = start[c + 1];
        if (first === end) continue;
        const rightEnd = start[c + 2];
        for (let k = first; k < end; k++) {
          const i = order[k];
          separate(i, k + 1, rightEnd);
          for (let row = 0; row < 4; row++) {
            const near = c + rows[row];
            separate(i, start[near - 1], start[near + 2]);
          }
        }
      }
    }

    /* 全部落ちて動きがほぼ止まったら、計算を休む */
    function checkResting() {
      if (released !== count) {
        settledSeconds = 0;
        return;
      }
      settledSeconds += STEP_SECONDS;
      if (settledSeconds < 2) return;
      let motion = 0;
      for (let i = 0; i < count; i++) motion = Math.max(motion, Math.abs(y[i] - oldY[i]));
      if (motion < 0.22 || settledSeconds > 5) resting = true;
    }
    /* 傾けた・振った時に、休んでいる計算を起こす */
    function wake() {
      resting = false;
      settledSeconds = 0;
    }

    /* 1/30 秒進める。くびれでは進む長さを flow までに抑える(粒が実際の砂より大きく、そのままでは速く落ちすぎるため)。引数は重力の向き(ふつうの重さが 1。y が下) */
    function step(gravityX, gravityY, gravityZ) {
      if (resting) return;
      for (let i = 0; i < count; i++) {
        const px = x[i],
          py = y[i],
          pz = z[i],
          vx = clamp((px - oldX[i]) * 0.88, -6.5, 6.5),
          vy = clamp((py - oldY[i]) * 0.88, -6.5, 6.5),
          vz = clamp((pz - oldZ[i]) * 0.88, -6.5, 6.5);
        oldX[i] = px;
        oldY[i] = stepY[i] = py;
        oldZ[i] = pz;
        x[i] = px + vx + gravityX * 0.55;
        y[i] = py + vy + gravityY * 0.55;
        z[i] = pz + vz + gravityZ * 0.55;
        keepInside(i);
      }
      sortIntoCells();
      if (steps++ % 8 === 0) reorder();
      for (let k = 0; k < 2; k++) {
        separateAll();
        for (let i = 0; i < count; i++) {
          if (y[i] > CENTER - NECK_LENGTH && y[i] < CENTER + NECK_LENGTH)
            y[i] = Math.min(y[i], stepY[i] + flow);
          keepInside(i);
        }
      }
      for (let i = 0; i < count; i++)
        if (!passed[i] && y[i] >= CENTER) {
          passed[i] = 1;
          released++;
        }
      if (released < count) seconds += STEP_SECONDS;
      checkResting();
    }

    /* 描画に渡す [x, y, z, 半径]。並びはいつも同じ粒の順。落ちている最中の粒は半径を負にして知らせる */
    function writeParticles(target) {
      for (let i = 0; i < count; i++) {
        const at = id[i] * 4;
        target[at] = x[i];
        target[at + 1] = y[i];
        target[at + 2] = z[i];
        target[at + 3] = passed[i] && y[i] - oldY[i] > 2 ? -radius[i] : radius[i];
      }
    }

    /* 器の外に出た粒の数(試験用) */
    function countOutside() {
      let outside = 0;
      for (let i = 0; i < count; i++)
        if (
          y[i] < TOP + radius[i] - 0.03 ||
          y[i] > BOTTOM - radius[i] + 0.03 ||
          Math.hypot(x[i], z[i]) > wallRadiusOf(y[i]) - radius[i] + 0.03
        )
          outside++;
      return outside;
    }

    fill();
    /* 球がきれいに並んだままだと砂に見えないので、軽く揺すってならす */
    for (let i = 0; i < 40; i++) step(Math.sin(i * 0.9) * 0.3, 1, Math.cos(i * 0.7) * 0.3);
    return {
      count,
      step,
      flip,
      wake,
      writeParticles,
      countOutside,
      releasedOf: () => released,
      secondsOf: () => seconds,
      isDone: () => released === count,
      isResting: () => resting,
    };
  }

  /* 端末の速さに合う細かさを選ぶ。いちばん粗い段の1回の時間(ms)から、粒の数に比例するとみなして、
     1回に使える 33ms の半分ほどに収まるいちばん細かい段の番号を返す */
  function levelFor(coarseMs) {
    const coarse = LEVELS[LEVELS.length - 1].count,
      found = LEVELS.findIndex((level) => (coarseMs * level.count) / coarse <= 18);
    return found < 0 ? LEVELS.length - 1 : found;
  }

  /* 断面の線 [[半径, 高さ], …](外側を下から上へ)を回した立体。角は creaseDegrees を超えたら折り目として残す。
     vertices は 1 点あたり 位置 3 + 法線 3 */
  function latheMeshOf(profile, segments, creaseDegrees, positions) {
    const crease = Math.cos((creaseDegrees * Math.PI) / 180);
    const normals = profile.slice(1).map((p, i) => {
      const dr = p[0] - profile[i][0],
        dy = p[1] - profile[i][1],
        length = Math.hypot(dr, dy) || 1;
      return [-dy / length, dr / length];
    });
    const rows = [];
    profile.forEach((point, i) => {
      const before = normals[i - 1],
        after = normals[i];
      if (!before || !after) rows.push([point, before || after, false]);
      else if (before[0] * after[0] + before[1] * after[1] < crease) {
        rows.push([point, before, true]);
        rows.push([point, after, false]);
      } else {
        const nr = before[0] + after[0],
          ny = before[1] + after[1],
          length = Math.hypot(nr, ny);
        rows.push([point, [nr / length, ny / length], false]);
      }
    });
    const vertices = [],
      indices = [];
    positions.forEach(([offsetX, offsetZ]) => {
      const start = vertices.length / 6;
      rows.forEach(([point, normal]) => {
        for (let k = 0; k < segments; k++) {
          const angle = (k / segments) * Math.PI * 2,
            c = Math.cos(angle),
            s = Math.sin(angle);
          vertices.push(offsetX + point[0] * c, point[1], offsetZ + point[0] * s);
          vertices.push(normal[0] * c, normal[1], normal[0] * s);
        }
      });
      for (let i = 0; i + 1 < rows.length; i++) {
        if (rows[i][2]) continue;
        for (let k = 0; k < segments; k++) {
          const a = start + i * segments + k,
            b = start + i * segments + ((k + 1) % segments);
          indices.push(a, b, b + segments, a, b + segments, a + segments);
        }
      }
    });
    return { vertices: new Float32Array(vertices), indices: new Uint16Array(indices) };
  }

  root.HourglassCore = { STEP_SECONDS, LEVELS, createSimulation, levelFor, latheMeshOf };
  if (typeof module !== 'undefined') module.exports = root.HourglassCore;
})(typeof window !== 'undefined' ? window : globalThis);
