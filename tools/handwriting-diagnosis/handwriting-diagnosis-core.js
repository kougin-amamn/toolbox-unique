/* 筆跡診断の計算(画面に依存せず Node で試せる)。書いた線を手本の画と照らし合わせ、
   書き癖カルテ・筆跡鑑定の項目の値と、診断に使う「どちら寄り」を求める */
(function () {
  'use strict';

  var SETTINGS = {
    MATCH_LIMIT: 0.45, // 手本の画との差(1画あたり)がこれより大きいと、対応が付かないとみなす
    PRESSURE_RANGE: 0.05, // 圧力の幅がこれ未満なら、筆圧は測れない(指・マウスは一定の値で来る)
    END_PART: 0.15, // 終筆として見る、画の終わりの長さの割合
    TRIM: 0.1, // 速さのムラで除く、画の始めと終わりの割合
    SMOOTH: 7, // 線の揺れで、ならすのに使う点の数
    STEP: 0.01, // 線を置き直す間隔(書く枠の一辺を 1)
    READING_LEAN: 0.3, // 診断に選ぶ「どちら寄り」の下限
    READING_MAX: 5, // 診断に出す数の上限
    NAME_GAP: 0.12, // 名前で、前の字からこれ以上(字の高さに対して)離れていれば次の字
    NAME_MIN_WIDTH: 0.5, // 名前で、字の幅がこれ未満の間は次の字にしない(川・小 など)
  };

  /* ---- 点と線の基本 ---- */

  function distance(a, b) {
    return Math.hypot(a.x - b.x, a.y - b.y);
  }

  function lengthOf(points) {
    var total = 0;
    for (var i = 1; i < points.length; i++) total += distance(points[i - 1], points[i]);
    return total;
  }

  function mean(values) {
    if (!values.length) return null;
    return (
      values.reduce(function (s, v) {
        return s + v;
      }, 0) / values.length
    );
  }

  function deviationOf(values) {
    if (values.length < 2) return null;
    var m = mean(values);
    return Math.sqrt(
      mean(
        values.map(function (v) {
          return (v - m) * (v - m);
        }),
      ),
    );
  }

  function boundsOf(points) {
    var b = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
    points.forEach(function (p) {
      b.minX = Math.min(b.minX, p.x);
      b.minY = Math.min(b.minY, p.y);
      b.maxX = Math.max(b.maxX, p.x);
      b.maxY = Math.max(b.maxY, p.y);
    });
    b.width = b.maxX - b.minX;
    b.height = b.maxY - b.minY;
    return b;
  }

  function allPoints(strokes) {
    return strokes.reduce(function (list, s) {
      return list.concat(s.points);
    }, []);
  }

  /* 線を等しい間隔の点に置き直す(時刻と圧力も間を取る) */
  function resample(points, step) {
    if (points.length < 2) return points.slice();
    var out = [points[0]],
      carry = 0;
    for (var i = 1; i < points.length; i++) {
      var a = points[i - 1],
        b = points[i],
        d = distance(a, b);
      while (carry + d >= step && d > 0) {
        var r = (step - carry) / d;
        a = {
          x: a.x + (b.x - a.x) * r,
          y: a.y + (b.y - a.y) * r,
          t: a.t + (b.t - a.t) * r,
          p: a.p + (b.p - a.p) * r,
        };
        out.push(a);
        d = distance(a, b);
        carry = 0;
      }
      carry += d;
    }
    if (distance(out[out.length - 1], points[points.length - 1]) > step * 0.3)
      out.push(points[points.length - 1]);
    return out;
  }

  function smooth(points, size) {
    var half = Math.floor(size / 2);
    return points.map(function (p, i) {
      var from = Math.max(0, i - half),
        to = Math.min(points.length - 1, i + half),
        x = 0,
        y = 0;
      for (var k = from; k <= to; k++) {
        x += points[k].x;
        y += points[k].y;
      }
      return { x: x / (to - from + 1), y: y / (to - from + 1), t: p.t, p: p.p };
    });
  }

  /* 始点と終点を結ぶ線からいちばん遠い点(折れる画の角) */
  function cornerIndexOf(points) {
    var a = points[0],
      b = points[points.length - 1],
      best = 0,
      far = -1,
      len = distance(a, b) || 1;
    points.forEach(function (p, i) {
      var d = Math.abs((b.x - a.x) * (a.y - p.y) - (a.x - p.x) * (b.y - a.y)) / len;
      if (d > far) {
        far = d;
        best = i;
      }
    });
    return best;
  }

  /* 右上がりを正とする角度(度) */
  function slantOf(from, to) {
    return (Math.atan2(-(to.y - from.y), to.x - from.x) * 180) / Math.PI;
  }

  /* ---- 1画 ---- */

  function measureStroke(stroke) {
    var points = stroke.points,
      first = points[0],
      last = points[points.length - 1],
      length = lengthOf(points),
      duration = Math.max(1, last.t - first.t);
    var speeds = [];
    for (var i = 1; i < points.length; i++) {
      var dt = points[i].t - points[i - 1].t;
      if (dt > 0) speeds.push({ t: points[i].t, v: distance(points[i - 1], points[i]) / dt });
    }
    /* 細かい点ごとの速さは揺れが大きいので、近くの5つでならしてから見る */
    var smoothed = speeds.map(function (s, i) {
      return mean(
        speeds.slice(Math.max(0, i - 2), i + 3).map(function (x) {
          return x.v;
        }),
      );
    });
    var from = first.t + duration * SETTINGS.TRIM,
      to = last.t - duration * SETTINGS.TRIM;
    var middle = smoothed.filter(function (v, i) {
      return speeds[i].t >= from && speeds[i].t <= to;
    });
    var middleMean = mean(middle);
    /* 終わりの 15% の速さ ÷ 画全体の速さ(はね・はらいは勢いが残るので大きい) */
    var endStart = length * (1 - SETTINGS.END_PART),
      walked = 0,
      endIndex = points.length - 1;
    for (var k = 1; k < points.length; k++) {
      walked += distance(points[k - 1], points[k]);
      if (walked >= endStart) {
        endIndex = k - 1;
        break;
      }
    }
    var endPoints = points.slice(endIndex);
    var endDuration = Math.max(1, last.t - points[endIndex].t);
    var speed = length / duration;
    return {
      length: length,
      duration: duration,
      speed: speed,
      unevenness: middle.length > 2 && middleMean > 0 ? deviationOf(middle) / middleMean : null,
      endForce: speed > 0 ? lengthOf(endPoints) / endDuration / speed : null,
      start: first,
      end: last,
    };
  }

  /* ---- 字の大きさに合わせる ---- */

  function normalizeCharacter(strokes) {
    var b = boundsOf(allPoints(strokes)),
      size = Math.max(b.width, b.height) || 1,
      offsetX = (size - b.width) / 2,
      offsetY = (size - b.height) / 2;
    return strokes.map(function (s) {
      return {
        type: s.type,
        points: s.points.map(function (p) {
          return {
            x: (p.x - b.minX + offsetX) / size,
            y: (p.y - b.minY + offsetY) / size,
            t: p.t,
            p: p.p,
          };
        }),
      };
    });
  }

  /* ---- 手本との照らし合わせ ---- */

  function pairCost(stroke, model) {
    var s = stroke.points[0],
      e = stroke.points[stroke.points.length - 1];
    var ms = { x: model.from[0], y: model.from[1] },
      me = { x: model.to[0], y: model.to[1] };
    var angle = Math.atan2(e.y - s.y, e.x - s.x),
      modelAngle = Math.atan2(me.y - ms.y, me.x - ms.x),
      turn = Math.abs(angle - modelAngle);
    if (turn > Math.PI) turn = 2 * Math.PI - turn;
    return distance(s, ms) + distance(e, me) + (0.3 * turn) / Math.PI;
  }

  /* 画数が同じ時、差の合計がいちばん小さい対応を探す(部分集合の動的計画法。8画で 2^8 通り) */
  function matchModel(strokes, model) {
    var n = model.length;
    if (strokes.length !== n)
      return { matched: false, reason: 'stroke-count', written: strokes.length, expected: n };
    var normalized = normalizeCharacter(strokes);
    var cost = normalized.map(function (s) {
      return model.map(function (m) {
        return pairCost(s, m);
      });
    });
    var size = 1 << n,
      best = new Array(size).fill(Infinity),
      from = new Array(size).fill(-1);
    best[0] = 0;
    for (var mask = 0; mask < size; mask++) {
      if (best[mask] === Infinity) continue;
      var i = bitCountOf(mask); // i 画目(書いた順)に、まだ使っていない手本の画を当てる
      if (i >= n) continue;
      for (var j = 0; j < n; j++) {
        if (mask & (1 << j)) continue;
        var next = mask | (1 << j),
          c = best[mask] + cost[i][j];
        if (c < best[next]) {
          best[next] = c;
          from[next] = j;
        }
      }
    }
    var order = new Array(n),
      m = size - 1;
    for (var w = n - 1; w >= 0; w--) {
      order[w] = from[m];
      m &= ~(1 << from[m]);
    }
    var average = best[size - 1] / n;
    if (average > SETTINGS.MATCH_LIMIT)
      return { matched: false, reason: 'shape', cost: average, order: order };
    return { matched: true, order: order, cost: average };
  }

  function bitCountOf(mask) {
    var count = 0;
    while (mask) {
      count += mask & 1;
      mask >>= 1;
    }
    return count;
  }

  /* 手本の何画目に当たる線か(order[書いた順] = 手本の番号)から、手本の順に並べ直す */
  function strokesInModelOrder(strokes, order) {
    var byModel = [];
    order.forEach(function (modelIndex, written) {
      byModel[modelIndex] = strokes[written];
    });
    return byModel;
  }

  /* ---- 字の形の項目 ---- */

  function horizontalPartOf(points, kind) {
    if (kind === 'horizontal') return points;
    return points.slice(0, cornerIndexOf(points) + 1);
  }

  /* 接筆: 縦の画の始点と、横から折れる画の始点の距離。横の画が縦の画より左から始まれば閉じている(負) */
  function joinOf(vertical, turning) {
    var a = vertical.points[0],
      b = turning.points[0],
      gap = distance(a, b);
    return b.x < a.x - 0.01 ? -gap : gap;
  }

  /* 転折: 角で向きが全体の 20% から 80% まで変わる間の、線の長さ(字の大きさを 1) */
  function cornerRoundnessOf(stroke) {
    var points = smooth(resample(stroke.points, 0.005), 3);
    if (points.length < 5) return null;
    var turns = [0];
    for (var i = 1; i < points.length - 1; i++) {
      var a1 = Math.atan2(points[i].y - points[i - 1].y, points[i].x - points[i - 1].x),
        a2 = Math.atan2(points[i + 1].y - points[i].y, points[i + 1].x - points[i].x),
        d = a2 - a1;
      while (d > Math.PI) d -= 2 * Math.PI;
      while (d < -Math.PI) d += 2 * Math.PI;
      /* 角は右回り(右へ進んで下へ)なので正の向きだけを足す。終わりのはねは含めない */
      turns.push(turns[turns.length - 1] + Math.max(0, d));
    }
    var corner = cornerIndexOf(points);
    var total = turns[Math.min(turns.length - 1, corner + Math.round(points.length * 0.15))];
    if (!(total > 0.5)) return null;
    var low = -1,
      high = -1;
    for (var k = 0; k < turns.length; k++) {
      if (low < 0 && turns[k] >= total * 0.2) low = k;
      if (high < 0 && turns[k] >= total * 0.8) high = k;
    }
    return Math.max(0, high - low) * 0.005;
  }

  function wobbleOf(stroke) {
    var points = resample(stroke.points, SETTINGS.STEP);
    if (points.length < SETTINGS.SMOOTH * 2) return null;
    /* 端はならすと線の向きに縮むだけなので、窓の半分ずつ除いて比べる */
    var smoothed = smooth(points, SETTINGS.SMOOTH),
      half = Math.floor(SETTINGS.SMOOTH / 2),
      squares = 0,
      count = 0;
    for (var i = half; i < points.length - half; i++) {
      squares += Math.pow(distance(points[i], smoothed[i]), 2);
      count++;
    }
    return Math.sqrt(squares / count) / lengthOf(points);
  }

  /* 始筆: 書き始めの向きと画の主な向きの差(度)と、書き始めで止まっていた時間(ミリ秒) */
  function startOf(stroke) {
    var points = stroke.points,
      length = lengthOf(points);
    if (length <= 0) return null;
    var walked = 0,
      head = 1;
    for (; head < points.length; head++) {
      walked += distance(points[head - 1], points[head]);
      if (walked >= length * 0.1) break;
    }
    var main = Math.atan2(
        points[points.length - 1].y - points[0].y,
        points[points.length - 1].x - points[0].x,
      ),
      first = Math.atan2(points[head].y - points[0].y, points[head].x - points[0].x),
      diff = Math.abs(first - main);
    if (diff > Math.PI) diff = 2 * Math.PI - diff;
    var moved = points.find(function (p) {
      return distance(p, points[0]) > 0.01;
    });
    return { angle: (diff * 180) / Math.PI, pause: moved ? moved.t - points[0].t : 0 };
  }

  /* ---- お題1つ ---- */

  function absent(reason, extra) {
    var r = { value: null, reason: reason };
    for (var k in extra || {}) r[k] = extra[k];
    return r;
  }

  function analyzeTask(task, strokes) {
    var result = { id: task.id, strokes: strokes.length, values: {} };
    var v = result.values;
    if (!strokes.length) return result;
    var measures = strokes.map(measureStroke);
    var points = allPoints(strokes),
      bounds = boundsOf(points);
    v.speed = mean(
      measures.map(function (m) {
        return m.speed * 1000;
      }),
    );
    v.unevenness = mean(
      measures
        .map(function (m) {
          return m.unevenness;
        })
        .filter(isNumber),
    );
    var gaps = [];
    for (var i = 1; i < strokes.length; i++) {
      var prev = strokes[i - 1].points;
      gaps.push(strokes[i].points[0].t - prev[prev.length - 1].t);
    }
    v.pause = gaps.length ? mean(gaps) : null;
    v.strokeTime = mean(
      measures.map(function (m) {
        return m.duration;
      }),
    );
    v.pressures = points.map(function (p) {
      return p.p;
    });
    v.pressureUnevenness = strokes.map(function (s) {
      var ps = s.points.map(function (p) {
        return p.p;
      });
      var m = mean(ps);
      return m > 0 ? deviationOf(ps) / m : null;
    });
    v.types = strokes.map(function (s) {
      return s.type;
    });
    if (task.free) return analyzeName(strokes, result);

    v.size = Math.max(bounds.width, bounds.height);
    var match = matchModel(strokes, task.strokes);
    result.match = match;
    v.order = match.matched
      ? match.order
          .map(function (modelIndex, written) {
            return modelIndex === written ? null : written + 1;
          })
          .filter(isNumber)
      : null;
    if (!match.matched) return result;

    var normalized = strokesInModelOrder(normalizeCharacter(strokes), match.order);
    var raw = strokesInModelOrder(strokes, match.order);
    var rawMeasures = strokesInModelOrder(measures, match.order);
    var resampled = resample(allPoints(normalized), SETTINGS.STEP);
    var center = boundsOf(allPoints(normalized));
    v.centerX = mean(resampled.map(pick('x'))) - (center.minX + center.maxX) / 2;
    v.centerY = mean(resampled.map(pick('y'))) - (center.minY + center.maxY) / 2;
    v.slants = [];
    v.tilts = [];
    v.wobbles = [];
    v.starts = [];
    v.ends = { stop: [], hook: [], sweep: [] };
    task.strokes.forEach(function (model, index) {
      var stroke = normalized[index],
        kind = model.kind;
      if (/^horizontal/.test(kind)) {
        var part = horizontalPartOf(stroke.points, kind);
        if (part.length > 1) v.slants.push(slantOf(part[0], part[part.length - 1]));
      }
      if (kind === 'vertical') {
        var s = stroke.points[0],
          e = stroke.points[stroke.points.length - 1];
        v.tilts.push((Math.atan2(e.x - s.x, e.y - s.y) * 180) / Math.PI);
      }
      if (kind === 'horizontal' || kind === 'vertical') {
        var w = wobbleOf(raw[index]);
        if (isNumber(w)) v.wobbles.push(w);
        var st = startOf(stroke);
        if (st) v.starts.push(st);
      }
      if (model.end && isNumber(rawMeasures[index].endForce))
        v.ends[model.end].push(rawMeasures[index].endForce);
    });
    if (isNumber(task.join && task.join[0])) {
      v.join = joinOf(normalized[task.join[0]], normalized[task.join[1]]);
      v.corner = cornerRoundnessOf(normalized[task.join[1]]);
    }
    if (task.radical) {
      var left = boundsOf(allPoints(normalized.slice(task.radical[0], task.radical[1]))),
        right = boundsOf(allPoints(normalized.slice(task.radical[1])));
      v.radicalGap = right.minX - left.maxX;
      v.radicalRatio = right.height > 0 ? left.height / right.height : null;
    }
    return result;
  }

  function analyzeName(strokes, result) {
    var v = result.values,
      characters = splitName(strokes);
    v.characters = characters.length;
    v.strokesPerCharacter = strokes.length / characters.length;
    v.slants = [];
    strokes.forEach(function (s) {
      var a = slantOf(s.points[0], s.points[s.points.length - 1]);
      if (Math.abs(a) <= 30 && lengthOf(s.points) > 0.05) v.slants.push(a);
    });
    if (characters.length < 2) return result;
    var heights = characters.map(function (c) {
      return c.bounds.height;
    });
    var height = mean(heights) || 1,
      spaces = [];
    for (var i = 1; i < characters.length; i++)
      spaces.push((characters[i].bounds.minX - characters[i - 1].bounds.maxX) / height);
    v.spacing = mean(spaces);
    v.lineWobble =
      deviationOf(
        characters.map(function (c) {
          return (c.bounds.minY + c.bounds.maxY) / 2;
        }),
      ) / height;
    return result;
  }

  /* 名前の線を字ごとに分ける。左から右へ書く前提で、前の字から離れていて、前の字に十分な幅がある時に次の字にする */
  function splitName(strokes) {
    if (!strokes.length) return [];
    var height = boundsOf(allPoints(strokes)).height || 1;
    var characters = [];
    strokes.forEach(function (s) {
      var b = boundsOf(s.points),
        current = characters[characters.length - 1];
      var isNext =
        !current ||
        (b.minX > current.bounds.maxX + SETTINGS.NAME_GAP * height &&
          current.bounds.width >= SETTINGS.NAME_MIN_WIDTH * height);
      if (isNext) characters.push({ strokes: [s], bounds: b });
      else {
        current.strokes.push(s);
        current.bounds = boundsOf(allPoints(current.strokes));
      }
    });
    return characters;
  }

  /* ---- まとめ ---- */

  function isNumber(v) {
    return typeof v === 'number' && isFinite(v);
  }

  function pick(key) {
    return function (o) {
      return o[key];
    };
  }

  function leanOf(value, range) {
    if (!isNumber(value) || !range) return null;
    var lean = (2 * (value - range[0])) / (range[1] - range[0]) - 1;
    return Math.max(-1, Math.min(1, lean));
  }

  /* 4つのお題の結果から、項目ごとの { value, lean, reason, detail } を作る */
  function summarize(results, data) {
    var byId = {};
    results.forEach(function (r) {
      byId[r.id] = r;
    });
    var shaped = results.filter(function (r) {
      return r.match && r.match.matched;
    });
    var characters = results.filter(function (r) {
      return isNumber(r.values.size);
    });
    var name = results.filter(function (r) {
      return data.tasks.some(function (t) {
        return t.id === r.id && t.free;
      });
    })[0];
    function collect(key) {
      return results.reduce(function (list, r) {
        return list.concat(r.values[key] || []);
      }, []);
    }
    function average(key, from) {
      return mean(
        (from || results)
          .map(function (r) {
            return r.values[key];
          })
          .filter(isNumber),
      );
    }
    var hooks = byId.ei && byId.ei.values.ends ? byId.ei.values.ends : null;
    var pressures = collect('pressures');
    var hasPressure =
      collect('types').indexOf('pen') >= 0 &&
      pressures.length > 0 &&
      Math.max.apply(null, pressures) - Math.min.apply(null, pressures) >= SETTINGS.PRESSURE_RANGE;
    var shapeReason = shaped.length ? null : 'shape-none';
    var starts = shaped.reduce(function (list, r) {
      return list.concat(r.values.starts || []);
    }, []);
    var slants = collect('slants'),
      tilts = collect('tilts'),
      wobbles = collect('wobbles');
    var allEnds = [];
    shaped.forEach(function (r) {
      ['stop', 'hook', 'sweep'].forEach(function (k) {
        allEnds = allEnds.concat(r.values.ends[k]);
      });
    });
    var joins = shaped
      .map(function (r) {
        return r.values.join;
      })
      .filter(isNumber);
    var corners = shaped
      .map(function (r) {
        return r.values.corner;
      })
      .filter(isNumber);
    var spread = [
      deviationOf(slants) !== null ? deviationOf(slants) / 5 : null,
      deviationOf(tilts) !== null ? deviationOf(tilts) / 5 : null,
      characters.length > 1
        ? deviationOf(characters.map(sizeOf)) / mean(characters.map(sizeOf)) / 0.15
        : null,
      deviationOf(allEnds) !== null ? deviationOf(allEnds) / 0.5 : null,
    ].filter(isNumber);

    var values = {
      size: { value: characters.length ? mean(characters.map(sizeOf)) * 100 : null },
      slant: { value: mean(slants) },
      speed: { value: average('speed'), detail: average('strokeTime') },
      unevenness: { value: average('unevenness') },
      pause: { value: average('pause') },
      wobble: { value: wobbles.length ? mean(wobbles) * 1000 : null, reason: shapeReason },
      pressure: hasPressure
        ? {
            value: mean(pressures) * 100,
            detail: mean(collect('pressureUnevenness').filter(isNumber)),
          }
        : { value: null, reason: 'no-pressure' },
      ending: hooks
        ? { value: mean(hooks.hook.concat(hooks.sweep)) }
        : { value: null, reason: reasonOf(byId.ei) },
      center: shaped.length
        ? { value: average('centerY', shaped) * 100, detail: average('centerX', shaped) * 100 }
        : { value: null, reason: shapeReason },
      start: starts.length
        ? {
            value: mean(starts.map(pick('angle'))),
            detail: mean(starts.map(pick('pause'))),
          }
        : { value: null, reason: shapeReason },
      hook:
        hooks && hooks.hook.length
          ? { value: mean(hooks.hook) }
          : { value: null, reason: reasonOf(byId.ei) },
      sweep:
        hooks && hooks.sweep.length
          ? { value: mean(hooks.sweep) }
          : { value: null, reason: reasonOf(byId.ei) },
      join: joins.length
        ? { value: mean(joins) * 100 }
        : { value: null, reason: reasonOf(byId.kuchi) },
      corner: corners.length
        ? { value: mean(corners) * 100 }
        : { value: null, reason: reasonOf(byId.kuchi) },
      radical:
        byId.mei && isNumber(byId.mei.values.radicalGap)
          ? { value: byId.mei.values.radicalGap * 100, detail: byId.mei.values.radicalRatio }
          : { value: null, reason: reasonOf(byId.mei) },
      order: {
        value: null,
        list: results
          .filter(function (r) {
            return r.match;
          })
          .map(function (r) {
            return {
              id: r.id,
              matched: r.match.matched,
              reason: r.match.reason,
              written: r.match.written,
              expected: r.match.expected,
              differ: r.values.order,
            };
          }),
      },
      spacing:
        name && isNumber(name.values.spacing)
          ? { value: name.values.spacing * 100, detail: name.values.lineWobble * 100 }
          : { value: null, reason: 'one-character' },
      continuity:
        name && isNumber(name.values.pause)
          ? { value: name.values.pause, detail: name.values.strokesPerCharacter }
          : { value: null, reason: 'too-few' },
      spread: spread.length ? { value: mean(spread) * 100 } : { value: null, reason: 'too-few' },
    };
    data.items.forEach(function (item) {
      var entry = values[item.id] || { value: null };
      entry.lean = leanOf(entry.value, item.range);
      if (entry.value === null && !entry.reason && item.id !== 'order') entry.reason = 'too-few';
      values[item.id] = entry;
    });
    return values;
  }

  function sizeOf(r) {
    return r.values.size;
  }

  function reasonOf(result) {
    if (!result) return 'too-few';
    if (!result.match) return 'too-few';
    return result.match.matched ? 'too-few' : result.match.reason;
  }

  /* 「どちら寄り」の大きい順に、下限を超える物を上限の数まで選ぶ */
  function readingsOf(summary, data) {
    return data.readings
      .map(function (reading) {
        var entry = summary[reading.item];
        return { reading: reading, lean: entry ? entry.lean : null };
      })
      .filter(function (r) {
        return isNumber(r.lean) && Math.abs(r.lean) > SETTINGS.READING_LEAN;
      })
      .sort(function (a, b) {
        return Math.abs(b.lean) - Math.abs(a.lean);
      })
      .slice(0, SETTINGS.READING_MAX)
      .map(function (r) {
        return { item: r.reading.item, side: r.lean > 0 ? 'high' : 'low', lean: r.lean };
      });
  }

  var api = {
    SETTINGS: SETTINGS,
    measureStroke: measureStroke,
    normalizeCharacter: normalizeCharacter,
    matchModel: matchModel,
    analyzeTask: analyzeTask,
    splitName: splitName,
    summarize: summarize,
    readingsOf: readingsOf,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.HandwritingCore = api;
})();
