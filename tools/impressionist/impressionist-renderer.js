/* 印象派アトリエの描画(WebGL2)。筆を四角形のインスタンスとして描き、縁のぼかしは筆の配置の計算と同じ形にする。
   筆のデータ(Float32Array、1本 12 個)は層ごとに持ち、GPU の状態が失われた時は描き直す。window.ImpressionistRenderer */
(function () {
  'use strict';

  var FIELDS = 12,
    STRIDE = FIELDS * 4;

  var VERTEX = [
    '#version 300 es',
    'layout(location = 0) in vec2 corner;',
    'layout(location = 1) in vec4 shape;', // x, y, 幅, 長さ(長辺に対する割合)
    'layout(location = 2) in float angle;',
    'layout(location = 3) in vec3 color;', // 線形RGB
    'layout(location = 4) in float opacity;',
    'layout(location = 5) in float seed;',
    'uniform vec2 size;',
    'uniform float longSide;',
    'out vec2 local;',
    'out vec3 strokeColor;',
    'out float strokeOpacity;',
    'out float strokeSeed;',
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
    '}',
  ].join('\n');

  var FRAGMENT = [
    '#version 300 es',
    'precision highp float;',
    'in vec2 local;',
    'in vec3 strokeColor;',
    'in float strokeOpacity;',
    'in float strokeSeed;',
    'uniform float feather;',
    'uniform float bristle;',
    'out vec4 outColor;',
    'float edge(float t) { return clamp((1.0 - t) / feather, 0.0, 1.0); }',
    'vec3 srgb(vec3 c) {',
    '  return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(vec3(0.0031308), c));',
    '}',
    'float hash(float x) { return fract(sin(x * 12.9898 + strokeSeed * 0.0137) * 43758.5453); }',
    'void main() {',
    '  float a = edge(abs(local.x)) * edge(abs(local.y)) * strokeOpacity;',
    '  if (a <= 0.0) discard;',
    /* 筆の毛の筋: 幅の向きに細かく明るさを揺らす(平均はほぼ 0 なので、計算用の絵では省く) */
    '  float streak = (hash(floor((local.y * 0.5 + 0.5) * 9.0)) - 0.5) * bristle;',
    '  vec3 c = clamp(srgb(max(strokeColor, 0.0)) + streak, 0.0, 1.0);',
    '  outColor = vec4(c * a, a);',
    '}',
  ].join('\n');

  function create(canvas, options) {
    var gl = null,
      program = null,
      quad = null,
      layers = [],
      uniforms = {},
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

    function setUp() {
      gl = canvas.getContext('webgl2', {
        alpha: false,
        antialias: false,
        premultipliedAlpha: true,
        preserveDrawingBuffer: true,
      });
      if (!gl) throw new Error('webgl2');
      program = gl.createProgram();
      gl.attachShader(program, compile(gl.VERTEX_SHADER, VERTEX));
      gl.attachShader(program, compile(gl.FRAGMENT_SHADER, FRAGMENT));
      gl.linkProgram(program);
      if (!gl.getProgramParameter(program, gl.LINK_STATUS))
        throw new Error(gl.getProgramInfoLog(program));
      ['size', 'longSide', 'feather', 'bristle'].forEach(function (name) {
        uniforms[name] = gl.getUniformLocation(program, name);
      });
      quad = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, quad);
      gl.bufferData(
        gl.ARRAY_BUFFER,
        new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]),
        gl.STATIC_DRAW,
      );
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      layers.forEach(function (layer) {
        layer.buffer = upload(layer.data);
      });
    }

    function upload(data) {
      var buffer = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
      return buffer;
    }

    function clear() {
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.clearColor(paper[0], paper[1], paper[2], 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
    }

    /* 層 index の筆のうち from 本目から to 本目の前までを描く(WebGL2 には始まりのインスタンスの指定が無いので、属性の位置をずらす) */
    function draw(index, from, to) {
      if (lost || to <= from) return;
      var layer = layers[index];
      gl.useProgram(program);
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.uniform2f(uniforms.size, canvas.width, canvas.height);
      gl.uniform1f(uniforms.longSide, Math.max(canvas.width, canvas.height));
      gl.uniform1f(uniforms.feather, feather);
      gl.uniform1f(uniforms.bristle, options.bristle);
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
      ].forEach(function (a) {
        gl.enableVertexAttribArray(a[0]);
        gl.vertexAttribPointer(a[0], a[1], gl.FLOAT, false, STRIDE, base + a[2]);
        gl.vertexAttribDivisor(a[0], 1);
      });
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, to - from);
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
      onLost('restored');
    });

    setUp();
    return {
      /* 大きさを決めて下地の色で塗り、層を捨てる */
      reset: function (width, height) {
        canvas.width = width;
        canvas.height = height;
        layers.forEach(function (layer) {
          if (!lost) gl.deleteBuffer(layer.buffer);
        });
        layers = [];
        clear();
      },
      addLayer: function (data) {
        layers.push({ data: data, buffer: lost ? null : upload(data) });
        return layers.length - 1;
      },
      draw: draw,
      countOf: countOf,
      /* 層 0 から upTo までを全部描き直す */
      drawUpTo: function (upTo) {
        if (lost) return;
        clear();
        for (var i = 0; i <= upTo && i < layers.length; i++) draw(i, 0, countOf(i));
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
        gl.deleteBuffer(quad);
        gl.deleteProgram(program);
        layers = [];
        var extension = release && gl.getExtension('WEBGL_lose_context');
        if (extension) extension.loseContext();
      },
    };
  }

  window.ImpressionistRenderer = { create: create };
})();
