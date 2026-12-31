/* 砂時計の描画(window.HourglassRenderer)。WebGL2 を直接使う。動かない木と背景は1回だけ描いて取っておき、
   毎回描くのは砂とガラスだけにして軽くする。HourglassCore の latheMeshOf で立体を作る */
(function (root) {
  'use strict';

  /* 砂時計が入る範囲(中心からの幅と高さ)と、横に倒した時に要る範囲 */
  const HALF_WIDTH = 173,
    HALF_HEIGHT = 315,
    BODY_WIDTH = 158,
    BODY_HEIGHT = 292;
  /* 描く細かさ。重い端末では下の段へ落とす(画面の倍率の上限と、細かい砂の数の割合) */
  const QUALITY_LEVELS = [
    { ratio: 2, grains: 1 },
    { ratio: 1.5, grains: 0.6 },
    { ratio: 1, grains: 0.4 },
  ];
  const MAX_PIXELS = 1.8e6;

  const HEAD = `#version 300 es
precision highp float;
precision highp int;
`;
  const FRAGMENT_HEAD =
    HEAD +
    `out vec4 outColor;
float square(float x){return x*x;}
uniform vec2 roll;
// 端末を傾けても光は部屋に止まって見えるように、面の向きを部屋の向きに直す
vec3 roomOf(vec3 n){return vec3(n.x*roll.x-n.y*roll.y,n.x*roll.y+n.y*roll.x,n.z);}
`;
  const SCREEN_VERTEX =
    HEAD +
    `out vec2 uv;
void main(){uv=vec2(float((gl_VertexID<<1)&2),float(gl_VertexID&2));gl_Position=vec4(uv*2.-1.,0.,1.);}`;
  /* view は、画面の半分に入る幅と高さ、中心を上下にずらす量 */
  const PROJECTION = `uniform vec3 view;
vec4 projectionOf(vec3 v){return vec4(v.x/view.x,view.z-v.y/view.y,-v.z/420.,1.);}
`;

  /* 撮影台の背景。端は page の色に溶かし、canvas の外とつながって見えるようにする */
  const BACKDROP_FRAGMENT =
    FRAGMENT_HEAD +
    `in vec2 uv;uniform vec3 view;uniform vec3 page;uniform float lift;
void main(){
 vec2 p=vec2((uv.x*2.-1.)*view.x,(uv.y*2.-1.-view.z)*view.y);
 float glow=exp(-square((p.x+20.*roll.x)/190.)-square((p.y-70.*roll.x)/300.));
 float contact=exp(-square(p.x/135.)-square((p.y+284.)/9.));
 float halo=exp(-square((p.x-22.)/165.)-square((p.y+286.)/22.));
 vec3 c=mix(page,vec3(.945,.925,.88),glow*.85)*(1.-(.30*contact+.12*halo)*lift);
 outColor=vec4(mix(c,page,smoothstep(.72,1.,abs(uv.x*2.-1.))),1.);
}`;

  const MESH_VERTEX =
    HEAD +
    `in vec3 position;in vec3 normal;uniform mat3 camera;out vec3 viewNormal;out vec3 place;
` +
    PROJECTION +
    `void main(){gl_Position=projectionOf(camera*vec3(position.x,position.y-256.,position.z));viewNormal=camera*normal;place=position;}`;

  /* 写真の照明のような四角い光の映り込み */
  const PANEL = `float panelOf(vec2 p,vec2 center,vec2 size,float softness){vec2 d=abs(p-center)-size;return 1.-smoothstep(0.,softness,max(d.x,d.y));}
`;

  const WOOD_FRAGMENT =
    FRAGMENT_HEAD +
    PANEL +
    `in vec3 viewNormal;in vec3 place;uniform bool upright;uniform vec2 posts[3];
float hashOf(vec3 p){p=fract(p*.1031);p+=dot(p,p.yxz+33.33);return fract((p.x+p.y)*p.z);}
float noiseOf(vec3 x){vec3 p=floor(x),f=fract(x);f=f*f*(3.-2.*f);
return mix(mix(mix(hashOf(p),hashOf(p+vec3(1,0,0)),f.x),mix(hashOf(p+vec3(0,1,0)),hashOf(p+vec3(1,1,0)),f.x),f.y),mix(mix(hashOf(p+vec3(0,0,1)),hashOf(p+vec3(1,0,1)),f.x),mix(hashOf(p+vec3(0,1,1)),hashOf(p+vec3(1,1,1)),f.x),f.y),f.z);}
void main(){
 vec3 n=roomOf(normalize(viewNormal));
 vec3 p=upright?place.yxz*vec3(.016,.24,.24):place*vec3(.016,.19,.24);
 float warp=noiseOf(p*.41)*2.9+noiseOf(p*.16)*4.;
 vec3 t=p+warp*vec3(.07,.27,.55);
 float grain=clamp(.40+.64*(noiseOf(t*.56)-.5)+.28*(noiseOf(t*vec3(1.3,2.4,2.4))-.5)+.14*(noiseOf(t*8.)-.5),0.,1.);
 vec3 c=mix(vec3(.11,.055,.031),vec3(.44,.235,.116),grain);
 float key=max(0.,dot(n,normalize(vec3(-.45,-.70,.52))));
 float fill=max(0.,dot(n,normalize(vec3(.85,-.12,.55))));
 vec3 r=reflect(vec3(0.,0.,-1.),n);
 float gloss=panelOf(r.xy,vec2(-.38,-.52),vec2(.36,.46),.27)*smoothstep(-.4,.24,r.z);
 float rim=panelOf(r.xy,vec2(.72,-.02),vec2(.08,.74),.13)*smoothstep(-.4,.3,r.z);
 c=c*(.62+.47*key+.17*fill)+vec3(.105,.087,.069)*gloss+vec3(.062,.053,.044)*rim;
 // 台とガラス・支柱が接する所のかげり
 float inner=exp(-square(min(abs(place.y-34.5),abs(place.y-477.5))/5.));
 float ring=exp(-square((length(place.xz)-88.)/6.));
 float nearest=upright?0.:min(length(place.xz-posts[0]),min(length(place.xz-posts[1]),length(place.xz-posts[2])));
 c*=1.-inner*(.20*ring+.23*exp(-square(nearest/26.)));
 outColor=vec4(c,1.);
}`;

  /* 取っておいた木と背景を、奥行きごと画面に戻す */
  const RESTORE_FRAGMENT =
    FRAGMENT_HEAD +
    `in vec2 uv;uniform sampler2D colorMap;uniform highp sampler2D depthMap;
void main(){outColor=vec4(texture(colorMap,uv).rgb,1.);gl_FragDepth=texture(depthMap,uv).r;}`;

  /* 計算の1粒を grains 個の細かい砂に見せる。落ちている粒(半径が負)は、筋に沿って縦に散らす */
  const SAND_VERTEX =
    HEAD +
    PROJECTION +
    `in vec4 particle;uniform float unitPixels;uniform mat3 camera;uniform float grains;out float size;out float tone;
void main(){
 tone=fract(sin(float(gl_VertexID)*19.137+23.4)*43758.5453);
 size=abs(particle.w);vec3 center=vec3(particle.x,particle.y-256.,particle.z);
 if(grains>1.){
  float k=float(gl_InstanceID),h=1.-2.*(k+.5)/grains,side=sqrt(max(0.,1.-h*h)),a=k*2.399963+tone*6.283185;
  float s=fract(tone*31.7+k*.618);
  center+=size*(particle.w<0.?vec3(cos(a)*.42*s,(k/grains-.48)*7.+tone,sin(a)*.42*s):(.66+.18*s)*vec3(side*cos(a),h,side*sin(a)));
  if(particle.w<0.)center.y=max(center.y,-10.);
  size*=(.27+.045*fract(tone*9.7+k*.37))*sqrt(25./grains);
  tone=fract(tone+k*.173);
 }
 // 器の底と天井は丸く絞られているので、砂もそれに合わせて寄せる
 float y=center.y+256.;
 center.xz*=.86-.21*exp(-pow(min(y-42.,470.-y)/31.,2.));size*=.89;
 gl_Position=projectionOf(camera*center);gl_PointSize=max(1.,size*2.*unitPixels);
}`;
  const SAND_FRAGMENT =
    FRAGMENT_HEAD +
    `in float size;in float tone;uniform vec3 sandColor;
void main(){
 vec2 q=gl_PointCoord*2.-1.;float r=dot(q,q);if(r>1.)discard;
 float nz=sqrt(1.-r),light=max(0.,dot(roomOf(vec3(q,nz)),normalize(vec3(-.5,-.6,.8))));
 vec3 c=sandColor*(.60+.52*light)*(.76+.43*tone)+vec3(.014)*light;
 c*=.92+.13*fract(sin(dot(gl_FragCoord.xy+tone*73.,vec2(127.1,311.7)))*43758.5453);
 gl_FragDepth=clamp(gl_FragCoord.z-size*nz/840.,0.,1.);
 outColor=vec4(c,1.);
}`;

  /* ガラス。奥の面は薄く重ね、手前の面は後ろの絵をわずかに曲げて映す */
  const GLASS_FRAGMENT =
    FRAGMENT_HEAD +
    PANEL +
    `in vec3 viewNormal;uniform bool front;uniform sampler2D behind;uniform vec2 pixels;
void main(){
 vec3 n=normalize(viewNormal);
 if(front!=(n.z>=0.))discard;
 float facing=abs(n.z),edge=pow(1.-facing,4.);
 vec3 lit=roomOf(front?n:-n);
 vec3 r=reflect(vec3(0.,0.,-1.),lit);
 float large=panelOf(r.xy,vec2(-.58,-.12),vec2(.21,.76),.14)*smoothstep(-.45,.2,r.z);
 if(!front){outColor=vec4(.47,.52,.53,.035+.14*edge+.10*large);return;}
 float narrow=panelOf(r.xy,vec2(.74,-.08),vec2(.075,.7),.08)*smoothstep(-.5,.12,r.z);
 float streak=exp(-square((abs(lit.x)-.94)/.032))*(.45+.55*facing);
 vec2 bend=vec2(n.x,-n.y)*(.003+.009*edge);
 vec3 c=texture(behind,clamp(gl_FragCoord.xy/pixels+bend,vec2(.001),vec2(.999))).rgb*mix(vec3(.984,.996,.996),vec3(.47,.54,.56),edge*.76);
 c=mix(c,vec3(.99,1.,1.),clamp(large*.66+narrow*.80+streak*.34+.0036+.0864*edge,0.,.94));
 outColor=vec4(mix(c,vec3(.48,.53,.54),exp(-square((facing-.20)/.095))*.24),1.);
}`;

  /* 3×3 の行列(列ごとに並べる)。axis のまわりに angle だけ回す */
  function matrixOf([x, y, z], angle) {
    const c = Math.cos(angle),
      s = Math.sin(angle),
      t = 1 - c;
    return [
      t * x * x + c,
      t * x * y + s * z,
      t * x * z - s * y,
      t * x * y - s * z,
      t * y * y + c,
      t * y * z + s * x,
      t * x * z + s * y,
      t * y * z - s * x,
      t * z * z + c,
    ];
  }
  function productOf(a, b) {
    return a.map(
      (value, i) =>
        a[i % 3] * b[i - (i % 3)] +
        a[(i % 3) + 3] * b[i - (i % 3) + 1] +
        a[(i % 3) + 6] * b[i - (i % 3) + 2],
    );
  }

  /* canvas に描く物を作る。page は canvas の外の色(0〜1 の3つ)。parts は physics-hourglass-model.json の中身。WebGL2 が無い時は null を返す */
  function createRenderer(canvas, parts, page) {
    const gl = canvas.getContext('webgl2', {
      alpha: false,
      antialias: false,
      powerPreference: 'high-performance',
    });
    if (!gl) return null;

    function createProgram(vertexSource, fragmentSource) {
      const program = gl.createProgram();
      [
        [gl.VERTEX_SHADER, vertexSource],
        [gl.FRAGMENT_SHADER, fragmentSource],
      ].forEach(([type, source]) => {
        const shader = gl.createShader(type);
        gl.shaderSource(shader, source);
        gl.compileShader(shader);
        gl.attachShader(program, shader);
      });
      gl.linkProgram(program);
      if (!gl.getProgramParameter(program, gl.LINK_STATUS) && !gl.isContextLost())
        throw new Error(
          gl.getAttachedShaders(program).map(gl.getShaderInfoLog, gl).join(' ') ||
            gl.getProgramInfoLog(program),
        );
      const places = {};
      return {
        use: () => gl.useProgram(program),
        placeOf: (name) => (places[name] = places[name] || gl.getUniformLocation(program, name)),
        attributeOf: (name) => gl.getAttribLocation(program, name),
      };
    }
    const backdrop = createProgram(SCREEN_VERTEX, BACKDROP_FRAGMENT),
      restore = createProgram(SCREEN_VERTEX, RESTORE_FRAGMENT),
      wood = createProgram(MESH_VERTEX, WOOD_FRAGMENT),
      glass = createProgram(MESH_VERTEX, GLASS_FRAGMENT),
      sand = createProgram(SAND_VERTEX, SAND_FRAGMENT);

    const emptyArray = gl.createVertexArray();
    let triangles = 0;
    function createMesh(part) {
      const post = part.material === 'post',
        mesh = root.HourglassCore.latheMeshOf(
          part.profile,
          part.at.length > 1 ? 24 : 72,
          post ? 75 : 35,
          part.at,
        ),
        array = gl.createVertexArray(),
        program = part.material === 'glass' ? glass : wood;
      gl.bindVertexArray(array);
      gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
      gl.bufferData(gl.ARRAY_BUFFER, mesh.vertices, gl.STATIC_DRAW);
      [
        ['position', 0],
        ['normal', 12],
      ].forEach(([name, offset]) => {
        const place = program.attributeOf(name);
        if (place < 0) return;
        gl.enableVertexAttribArray(place);
        gl.vertexAttribPointer(place, 3, gl.FLOAT, false, 24, offset);
      });
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, mesh.indices, gl.STATIC_DRAW);
      triangles += mesh.indices.length / 3;
      return { array, size: mesh.indices.length, upright: post };
    }
    const woodMeshes = parts.filter((p) => p.material !== 'glass').map(createMesh),
      glassMeshes = parts.filter((p) => p.material === 'glass').map(createMesh),
      posts = new Float32Array(parts.find((p) => p.material === 'post').at.flat());

    const particleBuffer = gl.createBuffer(),
      particleArray = gl.createVertexArray();
    gl.bindVertexArray(particleArray);
    gl.bindBuffer(gl.ARRAY_BUFFER, particleBuffer);
    gl.enableVertexAttribArray(sand.attributeOf('particle'));
    gl.vertexAttribPointer(sand.attributeOf('particle'), 4, gl.FLOAT, false, 0, 0);

    /* 取っておく絵: なめらかに描く所(smooth)と、それを1画素ずつにまとめた色・奥行き(kept)。behind は手前のガラス越しに見える絵 */
    function createTexture(filter) {
      const texture = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      return texture;
    }
    const colorMap = createTexture(gl.NEAREST),
      depthMap = createTexture(gl.NEAREST),
      behindMap = createTexture(gl.LINEAR),
      smoothFrame = gl.createFramebuffer(),
      keptFrame = gl.createFramebuffer(),
      smoothColor = gl.createRenderbuffer(),
      smoothDepth = gl.createRenderbuffer(),
      samples = Math.min(4, gl.getParameter(gl.MAX_SAMPLES));

    let angles = { yaw: 0, pitch: 0 },
      look = null,
      roll = [1, 0],
      level = 0,
      isKept = false,
      hasFrames = false,
      margins = { top: 0, bottom: 0 };
    const view = { turn: 0, sizes: new Float32Array(3), unitPixels: 1 };

    /* 端末に合わせて画面ごと回していることがあるので、回す前の大きさを使う */
    const sizeOf = () => ({ width: canvas.clientWidth, height: canvas.clientHeight });
    function resize() {
      const box = sizeOf(),
        ratio = Math.min(
          window.devicePixelRatio || 1,
          QUALITY_LEVELS[level].ratio,
          Math.sqrt(MAX_PIXELS / Math.max(1, box.width * box.height)),
        ),
        height = Math.max(2, Math.round(box.height * ratio)),
        width = Math.max(2, Math.round(box.width * ratio));
      if (canvas.width === width && canvas.height === height && hasFrames) return;
      canvas.width = width;
      canvas.height = height;
      gl.bindTexture(gl.TEXTURE_2D, colorMap);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.bindTexture(gl.TEXTURE_2D, behindMap);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB8, width, height, 0, gl.RGB, gl.UNSIGNED_BYTE, null);
      gl.bindTexture(gl.TEXTURE_2D, depthMap);
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.DEPTH_COMPONENT24,
        width,
        height,
        0,
        gl.DEPTH_COMPONENT,
        gl.UNSIGNED_INT,
        null,
      );
      gl.bindRenderbuffer(gl.RENDERBUFFER, smoothColor);
      gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, gl.RGBA8, width, height);
      gl.bindRenderbuffer(gl.RENDERBUFFER, smoothDepth);
      gl.renderbufferStorageMultisample(
        gl.RENDERBUFFER,
        samples,
        gl.DEPTH_COMPONENT24,
        width,
        height,
      );
      gl.bindFramebuffer(gl.FRAMEBUFFER, smoothFrame);
      gl.framebufferRenderbuffer(
        gl.FRAMEBUFFER,
        gl.COLOR_ATTACHMENT0,
        gl.RENDERBUFFER,
        smoothColor,
      );
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, smoothDepth);
      gl.bindFramebuffer(gl.FRAMEBUFFER, keptFrame);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, colorMap, 0);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, depthMap, 0);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      hasFrames = true;
      isKept = false;
    }

    /* 見る向き(度)。左右はたて軸まわり、上下は画面の横軸まわり */
    function setCamera(yaw, pitch) {
      angles = { yaw, pitch };
      look = null;
      isKept = false;
    }
    /* 端末の傾き(度。右へ倒すと正)。光の向きと、見下ろす角度に使う。真横では真正面から見るようにして、
       逆さになった時に上下を入れ替えても絵がつながるようにする */
    function setRoll(degrees) {
      const angle = (degrees * Math.PI) / 180;
      roll = [Math.cos(angle), Math.sin(angle)];
      look = null;
      isKept = false;
    }
    function lookOf() {
      return productOf(
        matrixOf([1, 0, 0], (angles.pitch * roll[0] * Math.PI) / 180),
        matrixOf([0, 1, 0], (angles.yaw * Math.PI) / 180),
      );
    }
    /* 砂時計を置かない上下の幅(CSS の px) */
    function setMargins(top, bottom) {
      margins = { top, bottom };
      isKept = false;
    }

    /* 砂時計が枠に収まる大きさを決める。ひっくり返している間は、横に倒れた幅も入るまで小さくする */
    function fitView(turn) {
      const box = sizeOf(),
        height = Math.max(1, box.height - margins.top - margins.bottom),
        side = Math.abs(Math.sin(turn)),
        up = Math.abs(Math.cos(turn)),
        still = Math.min(box.width / 2 / HALF_WIDTH, height / 2 / HALF_HEIGHT),
        turning = Math.min(
          box.width / 2 / (side * BODY_HEIGHT + up * BODY_WIDTH),
          height / 2 / (side * BODY_WIDTH + up * BODY_HEIGHT),
        ),
        scale = Math.min(still, turning);
      view.turn = turn;
      view.unitPixels = (scale * canvas.height) / box.height;
      view.sizes.set([
        box.width / 2 / scale,
        box.height / 2 / scale,
        1 - (2 * (margins.top + height / 2)) / box.height,
      ]);
    }

    function drawMeshes(program, meshes) {
      meshes.forEach((mesh) => {
        if (program === wood) gl.uniform1i(wood.placeOf('upright'), mesh.upright ? 1 : 0);
        gl.bindVertexArray(mesh.array);
        gl.drawElements(gl.TRIANGLES, mesh.size, gl.UNSIGNED_SHORT, 0);
      });
    }

    /* 背景と木を、今の描き先へ描く */
    function drawStill(bodyCamera) {
      gl.disable(gl.BLEND);
      gl.disable(gl.DEPTH_TEST);
      gl.depthMask(true);
      gl.clear(gl.DEPTH_BUFFER_BIT);
      backdrop.use();
      gl.uniform3fv(backdrop.placeOf('view'), view.sizes);
      gl.uniform2fv(backdrop.placeOf('roll'), roll);
      gl.uniform3fv(backdrop.placeOf('page'), page);
      gl.uniform1f(backdrop.placeOf('lift'), Math.pow(Math.cos(view.turn) * roll[0], 8));
      gl.bindVertexArray(emptyArray);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.enable(gl.DEPTH_TEST);
      gl.depthFunc(gl.LEQUAL);
      wood.use();
      gl.uniform3fv(wood.placeOf('view'), view.sizes);
      gl.uniformMatrix3fv(wood.placeOf('camera'), false, bodyCamera);
      gl.uniform2fv(wood.placeOf('roll'), roll);
      gl.uniform2fv(wood.placeOf('posts'), posts);
      drawMeshes(wood, woodMeshes);
    }

    /* 背景と木をなめらかに描き、取っておく */
    function keepStill(bodyCamera) {
      const { width, height } = canvas;
      gl.bindFramebuffer(gl.FRAMEBUFFER, smoothFrame);
      drawStill(bodyCamera);
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, smoothFrame);
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, keptFrame);
      gl.blitFramebuffer(
        0,
        0,
        width,
        height,
        0,
        0,
        width,
        height,
        gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT,
        gl.NEAREST,
      );
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      isKept = true;
    }

    function bindTexture(unit, texture, program, name) {
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.uniform1i(program.placeOf(name), unit);
    }

    /* 1回ぶん描く。scene は次の物:
       particles(粒の [x, y, z, 半径])・grains(1粒を何粒に見せるか)・color(砂の色)、
       bodyTurn と sandTurn(器と砂を、水平な軸 axis でどれだけ回して見せるか)、
       isMoving(向きを変えている最中。取っておかずに直接描く。取り直す方が重いため) */
    function render(scene) {
      if (gl.isContextLost()) return;
      resize();
      look = look || lookOf();
      const { width, height } = canvas,
        axis = [Math.cos(scene.axis), 0, Math.sin(scene.axis)],
        bodyCamera = productOf(look, matrixOf(axis, scene.bodyTurn)),
        sandCamera = productOf(look, matrixOf(axis, scene.sandTurn)),
        grains = Math.max(1, Math.round(scene.grains * QUALITY_LEVELS[level].grains));
      gl.viewport(0, 0, width, height);
      fitView(scene.bodyTurn);
      if (scene.isMoving) {
        drawStill(bodyCamera);
        isKept = false;
      } else {
        if (!isKept) keepStill(bodyCamera);
        gl.disable(gl.BLEND);
        gl.enable(gl.DEPTH_TEST);
        gl.depthMask(true);
        gl.depthFunc(gl.ALWAYS);
        restore.use();
        bindTexture(1, depthMap, restore, 'depthMap');
        bindTexture(0, colorMap, restore, 'colorMap');
        gl.bindVertexArray(emptyArray);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        gl.depthFunc(gl.LEQUAL);
      }

      if (scene.particles) {
        gl.bindBuffer(gl.ARRAY_BUFFER, particleBuffer);
        gl.bufferData(gl.ARRAY_BUFFER, scene.particles, gl.DYNAMIC_DRAW);
        sand.use();
        gl.uniform3fv(sand.placeOf('view'), view.sizes);
        gl.uniformMatrix3fv(sand.placeOf('camera'), false, sandCamera);
        gl.uniform1f(sand.placeOf('unitPixels'), view.unitPixels);
        gl.uniform2fv(sand.placeOf('roll'), roll);
        gl.uniform1f(sand.placeOf('grains'), grains);
        gl.uniform3fv(sand.placeOf('sandColor'), scene.color);
        gl.bindVertexArray(particleArray);
        gl.drawArraysInstanced(gl.POINTS, 0, scene.particles.length / 4, grains);
      }

      gl.depthMask(false);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      glass.use();
      gl.uniform3fv(glass.placeOf('view'), view.sizes);
      gl.uniformMatrix3fv(glass.placeOf('camera'), false, bodyCamera);
      gl.uniform2fv(glass.placeOf('roll'), roll);
      gl.uniform2f(glass.placeOf('pixels'), width, height);
      gl.uniform1i(glass.placeOf('front'), 0);
      bindTexture(0, behindMap, glass, 'behind');
      drawMeshes(glass, glassMeshes);
      gl.copyTexSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 0, 0, width, height);
      gl.disable(gl.BLEND);
      gl.uniform1i(glass.placeOf('front'), 1);
      drawMeshes(glass, glassMeshes);
      gl.depthMask(true);
    }

    /* 細かさを1段落とす。落とせたら true */
    function lowerQuality() {
      if (level + 1 >= QUALITY_LEVELS.length) return false;
      level++;
      isKept = false;
      return true;
    }

    setCamera(6, -10);
    return {
      render,
      setCamera,
      setRoll,
      setMargins,
      lowerQuality,
      levelOf: () => level + 1,
      trianglesOf: () => triangles,
      errorOf: () => gl.getError(),
    };
  }

  root.HourglassRenderer = { createRenderer };
})(window);
