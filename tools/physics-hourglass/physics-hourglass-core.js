/* 物理演算の砂時計の計算(window.HourglassCore / Node)。砂粒の動き(Verlet 積分 + 位置の補正)と、断面の線から回転体を作る計算。画面は持たない */
(function (root) {
  'use strict';

  /* 長さの単位は、器の高さ(TOP〜BOTTOM)を 428 とした値。y は下向きが正で、くびれの中心が CENTER */
  const TOP = 42,
    BOTTOM = 470,
    CENTER = 256,
    MAX_RADIUS = 102,
    NECK_RADIUS = 5.05;
  const STEP_SECONDS = 1 / 30;
  const DEFAULT_COUNT = 1175,
    DEFAULT_SECONDS = 180,
    MIN_COUNT = 500,
    MAX_COUNT = 2000;

  const clamp = (value, low, high) => Math.max(low, Math.min(high, value));

  /* 器の内側の半径。1/4 刻みの表にしておき、間は直線でつなぐ */
  const TABLE_SCALE = 4,
    TABLE_SIZE = 512 * TABLE_SCALE + 2;
  const radiusTable = new Float32Array(TABLE_SIZE),
    slopeTable = new Float32Array(TABLE_SIZE);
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

  /* 近くの粒だけを調べるための升目。周りに1升の余白があるので、隣の 27 升は必ず表の中にある */
  const CELL = 9,
    CELLS_X = 28,
    CELLS_Y = 60,
    CELLS_Z = 28,
    LAYER = CELLS_X * CELLS_Y;
  const forwardCells = [];
  for (let z = -1; z <= 1; z++)
    for (let y = -1; y <= 1; y++)
      for (let x = -1; x <= 1; x++)
        if (z > 0 || (z === 0 && (y > 0 || (y === 0 && x > 0))))
          forwardCells.push(x + y * CELLS_X + z * LAYER);
  function cellOf(x, y, z) {
    return (
      (((x + 108) / CELL) | 0) +
      1 +
      (((y - TOP) / CELL) | 0) * CELLS_X +
      CELLS_X +
      ((((z + 108) / CELL) | 0) + 1) * LAYER
    );
  }

  /* 砂時計1つぶんの計算。count 粒を上の器に詰めた状態で始まる */
  function createSimulation(count) {
    const x = new Float32Array(count),
      y = new Float32Array(count),
      z = new Float32Array(count),
      oldX = new Float32Array(count),
      oldY = new Float32Array(count),
      oldZ = new Float32Array(count),
      radius = new Float32Array(count),
      passed = new Uint8Array(count),
      next = new Int32Array(count),
      occupied = new Int32Array(count),
      head = new Int32Array(LAYER * CELLS_Z),
      inNeck = [];
    let released = 0,
      seconds = 0,
      settledSeconds = 0,
      finished = false;

    /* 初めの詰め方: くびれのすぐ上から、球を重ねる並び(六方の層)で積む */
    function fill() {
      const spacing = 8.42;
      let n = 0,
        layer = 0;
      for (let py = CENTER - 5; py >= TOP + 5 && n < count; py -= spacing * Math.sqrt(2 / 3)) {
        const limit = wallRadiusOf(py) - 4.35;
        let pz = -limit + (layer % 2) * spacing * 0.288675;
        for (let row = 0; pz <= limit && n < count; pz += spacing * 0.8660254, row++) {
          let px = -limit + ((row + layer) % 2) * spacing * 0.5;
          for (; px <= limit && n < count; px += spacing) {
            if (px * px + pz * pz > limit * limit) continue;
            x[n] = oldX[n] = px;
            y[n] = oldY[n] = py;
            z[n] = oldZ[n] = pz;
            radius[n] = 3.76 + 0.42 * (((n * 97) % 101) / 100);
            n++;
          }
        }
        layer++;
      }
      if (n !== count) throw new Error('砂粒が器に入りきりません(' + n + ' / ' + count + ')');
    }

    /* 壁・底・天井の中へ戻す。くびれを通った粒は上へ戻さない(細い所で粒どうしが押し合うため) */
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
        const after = Math.hypot(px, pz),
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

    /* 2粒が重なっていたら半分ずつ離し、すべる向きの速さを摩擦で減らす */
    function separate(i, j) {
      let dx = x[i] - x[j],
        dy = y[i] - y[j],
        dz = z[i] - z[j],
        squared = dx * dx + dy * dy + dz * dz;
      const least = radius[i] + radius[j];
      if (squared >= least * least) return;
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
      x[i] += nx * push;
      y[i] += ny * push;
      z[i] += nz * push;
      x[j] -= nx * push;
      y[j] -= ny * push;
      z[j] -= nz * push;
      let vx = x[i] - oldX[i] - x[j] + oldX[j],
        vy = y[i] - oldY[i] - y[j] + oldY[j],
        vz = z[i] - oldZ[i] - z[j] + oldZ[j];
      const along = vx * nx + vy * ny + vz * nz;
      vx -= along * nx;
      vy -= along * ny;
      vz -= along * nz;
      const sliding = vx * vx + vy * vy + vz * vz,
        friction = sliding > 1e-9 ? Math.min(0.16, (push * 0.65) / Math.sqrt(sliding)) : 0;
      oldX[i] += vx * friction;
      oldY[i] += vy * friction;
      oldZ[i] += vz * friction;
      oldX[j] -= vx * friction;
      oldY[j] -= vy * friction;
      oldZ[j] -= vz * friction;
    }

    function separateAll() {
      head.fill(-1);
      let used = 0;
      for (let i = 0; i < count; i++) {
        const cell = cellOf(x[i], y[i], z[i]);
        if (head[cell] === -1) occupied[used++] = cell;
        next[i] = head[cell];
        head[cell] = i;
      }
      for (let k = 0; k < used; k++) {
        const cell = occupied[k],
          first = head[cell];
        for (let i = first; i >= 0; i = next[i])
          for (let j = next[i]; j >= 0; j = next[j]) separate(i, j);
        for (let d = 0; d < 13; d++) {
          const other = head[cell + forwardCells[d]];
          if (other < 0) continue;
          for (let i = first; i >= 0; i = next[i])
            for (let j = other; j >= 0; j = next[j]) separate(i, j);
        }
      }
    }

    /* くびれは1粒ずつしか通れない細さなので、下の粒から順に、追い越しが起きないようにそろえる */
    function lineUpNeck() {
      inNeck.length = 0;
      for (let i = 0; i < count; i++)
        if (y[i] > CENTER - 12 && y[i] < CENTER + 12) {
          y[i] = Math.min(y[i], oldY[i] + 4.3);
          inNeck.push(i);
        }
      inNeck.sort((a, b) => y[b] - y[a]);
      for (let k = 1; k < inNeck.length; k++) {
        const lower = inNeck[k - 1],
          upper = inNeck[k],
          dx = x[lower] - x[upper],
          dz = z[lower] - z[upper],
          least = radius[lower] + radius[upper],
          gap = Math.sqrt(Math.max(0, least * least - dx * dx - dz * dz));
        if (y[upper] > y[lower] - gap) {
          y[upper] = y[lower] - gap;
          oldY[upper] = Math.max(oldY[upper], y[upper]);
          keepInside(upper);
        }
      }
    }

    /* 全部落ちて動きがほぼ止まったら終わり */
    function checkFinished() {
      if (released !== count) {
        settledSeconds = 0;
        return;
      }
      settledSeconds += STEP_SECONDS;
      if (settledSeconds < 2) return;
      let highest = BOTTOM,
        motion = 0;
      for (let i = 0; i < count; i++) {
        highest = Math.min(highest, y[i]);
        motion = Math.max(motion, Math.abs(y[i] - oldY[i]));
      }
      if (highest > CENTER + 60 && (motion < 0.22 || settledSeconds > 5)) finished = true;
    }

    /* 1/30 秒進める。引数は重力の向き(ふつうの重さが 1。y が下) */
    function step(gravityX, gravityY, gravityZ) {
      if (finished) return;
      for (let i = 0; i < count; i++) {
        const px = x[i],
          py = y[i],
          pz = z[i],
          vx = clamp((px - oldX[i]) * 0.88, -6.5, 6.5),
          vy = clamp((py - oldY[i]) * 0.88, -6.5, 6.5),
          vz = clamp((pz - oldZ[i]) * 0.88, -6.5, 6.5);
        oldX[i] = px;
        oldY[i] = py;
        oldZ[i] = pz;
        x[i] = px + vx + gravityX * 0.55;
        y[i] = py + vy + gravityY * 0.55;
        z[i] = pz + vz + gravityZ * 0.55;
        keepInside(i);
      }
      for (let k = 0; k < 2; k++) {
        separateAll();
        for (let i = 0; i < count; i++) keepInside(i);
        lineUpNeck();
      }
      for (let i = 0; i < count; i++)
        if (!passed[i] && y[i] >= CENTER) {
          passed[i] = 1;
          released++;
        }
      seconds += STEP_SECONDS;
      checkFinished();
    }

    /* 描画に渡す [x, y, z, 半径]。落ちている最中の粒は半径を負にして知らせる */
    function writeParticles(target) {
      for (let i = 0; i < count; i++) {
        target[i * 4] = x[i];
        target[i * 4 + 1] = y[i];
        target[i * 4 + 2] = z[i];
        target[i * 4 + 3] = passed[i] && y[i] - oldY[i] > 2 ? -radius[i] : radius[i];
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
    return {
      count,
      step,
      writeParticles,
      countOutside,
      releasedOf: () => released,
      secondsOf: () => seconds,
      isFinished: () => finished,
    };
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

  /* 粒の数から見た時間の目安(秒)。1,175 粒で約3分の実測から、粒の数に比例するとみなす */
  function expectedSecondsOf(count) {
    return (count / DEFAULT_COUNT) * DEFAULT_SECONDS;
  }

  root.HourglassCore = {
    STEP_SECONDS,
    DEFAULT_COUNT,
    MIN_COUNT,
    MAX_COUNT,
    createSimulation,
    latheMeshOf,
    expectedSecondsOf,
    wallRadiusOf,
  };
  if (typeof module !== 'undefined') module.exports = root.HourglassCore;
})(typeof window !== 'undefined' ? window : globalThis);
