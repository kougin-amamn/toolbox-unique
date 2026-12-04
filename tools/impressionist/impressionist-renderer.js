/* 印象派アトリエの描画(WebGL2)。筆を四角形のインスタンスとして、色の面と高さの面(絵の具の厚み)の2つに描き、
   最後に高さから法線を求めて光を当てて画面に合わせる。筆の形と縁のぼかしは、筆の配置の計算(impressionist-planner.js)と同じ決まり。
   筆のデータ(Float32Array、1本 12 個)は層ごとに持ち、GPU の状態が失われた時は描き直す。window.ImpressionistRenderer */
(function () {
  'use strict';

  var FIELDS = 12,
    STRIDE = FIELDS * 4,
    HEIGHT_PER_STROKE = 0.04, // 1本の筆が足す絵の具の厚み(厚みの値 1 の時)
    RELIEF_SCALE = 7, // 高さの差を法線の傾きにする倍率(長辺 1024px の時)
    REFERENCE_LONG_SIDE = 1024;

  var STROKE_VERTEX = [
    '#version 300 es',
    'layout(location = 0) in vec2 corner;',
    'layout(location = 1) in vec4 shape;', // x, y, 幅, 長さ(長辺に対する割合)
    'layout(location = 2) in float angle;',
    'layout(location = 3) in vec3 color;', // 線形RGB
    'layout(location = 4) in float opacity;',
    'layout(location = 5) in float seed;',
    'layout(location = 6) in float thickness;',
    'layout(location = 7) in float brush;',
    'uniform vec2 size;',
    'uniform float longSide;',
    'out vec2 local;',
    'out vec3 strokeColor;',
    'out float strokeOpacity;',
    'out float strokeSeed;',
    'out float strokeThickness;',
    'flat out int strokeBrush;',
    'void main() {',
    '  float c = cos(angle), s = sin(angle);',
    '  vec2 halfSize = vec2(shape.w, shape.z) * 0.5 * longSide;',
    '  vec2 p = corner * halfSize;',
    '  vec2 world = shape.xy * longSide + vec2(p.x * c - p.y * s, p.x * s + p.y * c);',
    '  vec2 clip = world / size * 2.0 - 1.0;',
    '  gl_Position = vec4(clip.x, -clip.y, 0.0, 1.0);',
    '  local = corner;',
    '  strokeColor = color;',
    '  strokeOpacity = opacity;',
    '  strokeSeed = seed;',
    '  strokeThickness = thickness;',
    '  strokeBrush = int(brush + 0.5);',
    '}',
  ].join('\n');

  var STROKE_FRAGMENT = [
    '#version 300 es',
    'precision highp float;',
    'in vec2 local;',
    'in vec3 strokeColor;',
    'in float strokeOpacity;',
    'in float strokeSeed;',
    'in float strokeThickness;',
    'flat in int strokeBrush;',
    'uniform float feather;',
    'uniform float bristle;',
    'uniform float heightPerStroke;',
    'uniform int mode;', // 0 = 色の面、1 = 高さの面
    'out vec4 outColor;',
    'float edge(float t) { return clamp((1.0 - t) / feather, 0.0, 1.0); }',
    'vec3 srgb(vec3 c) {',
    '  return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(vec3(0.0031308), c));',
    '}',
    'float hash(float x) { return fract(sin(x * 12.9898 + strokeSeed * 0.0137) * 43758.5453); }',
    /* 筆の形(計算用の絵の maskOf と同じ): 丸筆・短いタッチは楕円、平筆・かすれは四角。曲線の区間のつなぎ目はぼかさない */
    'float maskOf(vec2 l) {',
    '  int flags = strokeBrush & 3, type = strokeBrush >> 2;',
    '  float au = abs(l.x), v = abs(l.y);',
    '  if (au >= 1.0 || v >= 1.0) return 0.0;',
    '  if ((type == 1 || type == 3) && flags == 0) {',
    '    float r = length(vec2(au, v));',
    '    return r >= 1.0 ? 0.0 : edge(r);',
    '  }',
    '  float along = l.x < 0.0 ? ((flags & 1) != 0 ? 1.0 : edge(au)) : ((flags & 2) != 0 ? 1.0 : edge(au));',
    '  return along * edge(v);',
    '}',
    'void main() {',
    '  float m = maskOf(local);',
    /* かすれ: 幅を14本の筋に、長さを3つに分け、乱数で 2 割を抜く(平均の被覆 0.8 は計算用の絵と同じ) */
    '  if ((strokeBrush >> 2) == 2) {',
    '    m *= step(hash(floor((local.y * 0.5 + 0.5) * 14.0) + floor((local.x * 0.5 + 0.5) * 3.0) * 7.0), 0.8);',
    '  }',
    '  float a = m * strokeOpacity;',
    '  if (a <= 0.0) discard;',
    /* 筆の毛の筋: 幅の向きに細かく揺らし、長さの向きに伸びた筋にする(平均はほぼ 0) */
    '  float streak = hash(floor((local.y * 0.5 + 0.5) * 9.0)) - 0.5;',
    '  if (mode == 0) {',
    '    vec3 c = clamp(srgb(max(strokeColor, 0.0)) + streak * bristle, 0.0, 1.0);',
    '    outColor = vec4(c * a, a);',
    '  } else {',
    '    outColor = vec4(heightPerStroke * strokeThickness * m * (0.75 + 0.5 * (streak + 0.5)), 0.0, 0.0, 0.0);',
    '  }',
    '}',
  ].join('\n');

  var COMPOSITE_VERTEX = [
    '#version 300 es',
    'out vec2 uv;',
    'void main() {',
    '  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));',
    '  uv = p;',
    '  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);',
    '}',
  ].join('\n');

  /* 高さから法線を求め、左上からの光で陰と弱い照り返しを付ける。relief 0 なら平らで、色の面そのまま */
  var COMPOSITE_FRAGMENT = [
    '#version 300 es',
    'precision highp float;',
    'in vec2 uv;',
    'uniform sampler2D colorTexture;',
    'uniform sampler2D heightTexture;',
    'uniform vec2 texel;',
    'uniform float strength;',
    'uniform float relief;',
    'uniform int view;', // 0 = 絵、1 = 高さ、2 = 法線
    'out vec4 outColor;',
    'float heightAt(vec2 p) { return texture(heightTexture, p).r; }',
    'void main() {',
    '  vec4 c = texture(colorTexture, uv);',
    '  float h = heightAt(uv);',
    '  float hx = heightAt(uv + vec2(texel.x, 0.0)) - heightAt(uv - vec2(texel.x, 0.0));',
    '  float hy = heightAt(uv + vec2(0.0, texel.y)) - heightAt(uv - vec2(0.0, texel.y));',
    '  vec3 n = normalize(vec3(-hx * strength, -hy * strength, 1.0));',
    '  if (view == 1) { outColor = vec4(vec3(clamp(h / 1.5, 0.0, 1.0)), 1.0); return; }',
    '  if (view == 2) { outColor = vec4(n * 0.5 + 0.5, 1.0); return; }',
    '  vec3 l = normalize(vec3(-0.45, 0.55, 0.7));',
    '  float shade = dot(n, l) / l.z;',
    '  float flat_ = pow(max(reflect(-l, vec3(0.0, 0.0, 1.0)).z, 0.0), 30.0);',
    '  float spec = max(pow(max(reflect(-l, n).z, 0.0), 30.0) - flat_, 0.0);',
    '  outColor = vec4(clamp(c.rgb * mix(1.0, shade, 0.45) + spec * 0.08 * relief, 0.0, 1.0), 1.0);',
    '}',
  ].join('\n');

  function create(canvas, options) {
    var gl = null,
      strokeProgram = null,
      compositeProgram = null,
      quad = null,
      layers = [],
      uniforms = {},
      targets = null,
      heightFormat = 'RGBA8',
      texture = { relief: options.relief || 0, bristle: options.bristle || 0 },
      view = 0,
      paper = options.paper,
      feather = options.feather,
      onLost = options.onLost || function () {},
      lost = false;

    function compile(type, source) {
      var shader = gl.createShader(type);
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS))
        throw new Error(gl.getShaderInfoLog(shader));
      return shader;
    }

    function link(vertex, fragment, names) {
      var program = gl.createProgram();
      gl.attachShader(program, compile(gl.VERTEX_SHADER, vertex));
      gl.attachShader(program, compile(gl.FRAGMENT_SHADER, fragment));
      gl.linkProgram(program);
      if (!gl.getProgramParameter(program, gl.LINK_STATUS))
        throw new Error(gl.getProgramInfoLog(program));
      names.forEach(function (name) {
        uniforms[name] = gl.getUniformLocation(program, name);
      });
      return program;
    }

    function setUp() {
      gl = canvas.getContext('webgl2', {
        alpha: false,
        antialias: false,
        premultipliedAlpha: true,
        preserveDrawingBuffer: true,
      });
      if (!gl) throw new Error('webgl2');
      /* 高さは小数で積み上げたい。描ける端末では 16 ビット浮動小数点、無ければ 8 ビット(厚い所で頭打ちになる) */
      heightFormat = gl.getExtension('EXT_color_buffer_float') ? 'RGBA16F' : 'RGBA8';
      strokeProgram = link(STROKE_VERTEX, STROKE_FRAGMENT, [
        'size',
        'longSide',
        'feather',
        'bristle',
        'heightPerStroke',
        'mode',
      ]);
      compositeProgram = link(COMPOSITE_VERTEX, COMPOSITE_FRAGMENT, [
        'colorTexture',
        'heightTexture',
        'texel',
        'strength',
        'relief',
        'view',
      ]);
      quad = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, quad);
      gl.bufferData(
        gl.ARRAY_BUFFER,
        new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]),
        gl.STATIC_DRAW,
      );
      layers.forEach(function (layer) {
        layer.buffer = upload(layer.data);
      });
      targets = null;
    }

    function upload(data) {
      var buffer = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
      return buffer;
    }

    function targetOf(internalFormat, format, type) {
      var tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        internalFormat,
        canvas.width,
        canvas.height,
        0,
        format,
        type,
        null,
      );
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      var framebuffer = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      return { texture: tex, framebuffer: framebuffer };
    }

    function makeTargets() {
      if (targets) {
        [targets.color, targets.height].forEach(function (t) {
          gl.deleteTexture(t.texture);
          gl.deleteFramebuffer(t.framebuffer);
        });
      }
      targets = {
        color: targetOf(gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE),
        height:
          heightFormat === 'RGBA16F'
            ? targetOf(gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT)
            : targetOf(gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE),
      };
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }

    function clear() {
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.bindFramebuffer(gl.FRAMEBUFFER, targets.color.framebuffer);
      gl.clearColor(paper[0], paper[1], paper[2], 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.bindFramebuffer(gl.FRAMEBUFFER, targets.height.framebuffer);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }

    function drawInto(target, mode, layer, from, to) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, target.framebuffer);
      gl.uniform1i(uniforms.mode, mode);
      gl.enable(gl.BLEND);
      if (mode === 0) gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      else gl.blendFunc(gl.ONE, gl.ONE);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, to - from);
    }

    /* 層 index の筆のうち from 本目から to 本目の前までを、色と高さの面に描く(WebGL2 には始まりのインスタンスの指定が無いので、属性の位置をずらす) */
    function strokes(index, from, to) {
      var layer = layers[index];
      gl.useProgram(strokeProgram);
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.uniform2f(uniforms.size, canvas.width, canvas.height);
      gl.uniform1f(uniforms.longSide, Math.max(canvas.width, canvas.height));
      gl.uniform1f(uniforms.feather, feather);
      gl.uniform1f(uniforms.bristle, texture.bristle);
      gl.uniform1f(uniforms.heightPerStroke, HEIGHT_PER_STROKE);
      gl.bindBuffer(gl.ARRAY_BUFFER, quad);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
      gl.vertexAttribDivisor(0, 0);
      gl.bindBuffer(gl.ARRAY_BUFFER, layer.buffer);
      var base = from * STRIDE;
      [
        [1, 4, 0],
        [2, 1, 16],
        [3, 3, 20],
        [4, 1, 32],
        [5, 1, 44],
        [6, 1, 36],
        [7, 1, 40],
      ].forEach(function (a) {
        gl.enableVertexAttribArray(a[0]);
        gl.vertexAttribPointer(a[0], a[1], gl.FLOAT, false, STRIDE, base + a[2]);
        gl.vertexAttribDivisor(a[0], 1);
      });
      drawInto(targets.color, 0, layer, from, to);
      drawInto(targets.height, 1, layer, from, to);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }

    /* 色と高さの面から、画面の絵を作る */
    function composite() {
      if (lost) return;
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.disable(gl.BLEND);
      gl.useProgram(compositeProgram);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, targets.color.texture);
      gl.uniform1i(uniforms.colorTexture, 0);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, targets.height.texture);
      gl.uniform1i(uniforms.heightTexture, 1);
      gl.uniform2f(uniforms.texel, 1 / canvas.width, 1 / canvas.height);
      var scale = Math.max(canvas.width, canvas.height) / REFERENCE_LONG_SIDE;
      gl.uniform1f(uniforms.strength, (texture.relief * RELIEF_SCALE) / scale);
      gl.uniform1f(uniforms.relief, texture.relief);
      gl.uniform1i(uniforms.view, view);
      for (var i = 0; i < 8; i++) gl.disableVertexAttribArray(i);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }

    function countOf(index) {
      return layers[index] ? layers[index].data.length / FIELDS : 0;
    }

    canvas.addEventListener('webglcontextlost', function (event) {
      event.preventDefault();
      lost = true;
      onLost('lost');
    });
    canvas.addEventListener('webglcontextrestored', function () {
      lost = false;
      setUp();
      makeTargets();
      onLost('restored');
    });

    setUp();
    return {
      /* 大きさを決めて下地の色で塗り、層を捨てる */
      reset: function (width, height) {
        canvas.width = width;
        canvas.height = height;
        if (lost) return;
        layers.forEach(function (layer) {
          gl.deleteBuffer(layer.buffer);
        });
        layers = [];
        makeTargets();
        clear();
        composite();
      },
      addLayer: function (data) {
        layers.push({ data: data, buffer: lost ? null : upload(data) });
        return layers.length - 1;
      },
      draw: function (index, from, to) {
        if (lost || to <= from) return;
        strokes(index, from, to);
        composite();
      },
      countOf: countOf,
      /* 層 0 から upTo までを全部描き直す */
      drawUpTo: function (upTo) {
        if (lost) return;
        clear();
        for (var i = 0; i <= upTo && i < layers.length; i++)
          if (countOf(i)) strokes(i, 0, countOf(i));
        composite();
      },
      /* 絵の具の質感: relief(厚みの陰影 0〜1)と bristle(毛の筋)。毛の筋は描き直すと効く */
      setTexture: function (next) {
        texture = { relief: next.relief, bristle: next.bristle };
        if (!lost && targets) composite();
      },
      /* 0 = 絵、1 = 高さ、2 = 法線 */
      setView: function (next) {
        view = next;
        if (!lost && targets) composite();
      },
      heightFormat: function () {
        return heightFormat;
      },
      layerCount: function () {
        return layers.length;
      },
      dataOf: function (index) {
        return layers[index].data;
      },
      isLost: function () {
        return lost;
      },
      /* 後片付け。release の時は WebGL の文脈も手放す(保存用の大きな canvas のメモリを早く返すため) */
      dispose: function (release) {
        if (!gl || lost) return;
        layers.forEach(function (layer) {
          gl.deleteBuffer(layer.buffer);
        });
        if (targets)
          [targets.color, targets.height].forEach(function (t) {
            gl.deleteTexture(t.texture);
            gl.deleteFramebuffer(t.framebuffer);
          });
        gl.deleteBuffer(quad);
        gl.deleteProgram(strokeProgram);
        gl.deleteProgram(compositeProgram);
        layers = [];
        var extension = release && gl.getExtension('WEBGL_lose_context');
        if (extension) extension.loseContext();
      },
    };
  }

  window.ImpressionistRenderer = { create: create };
})();
