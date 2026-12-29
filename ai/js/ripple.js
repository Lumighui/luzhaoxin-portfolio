/* ============================================================
   ripple.js — 首页"波纹失真"（WebGL 水面涟漪）
   纹理以 data URI 内联，避免 file:// 下的跨域污染
   ============================================================ */
(function () {
  var canvas = document.getElementById('ripple');
  if (!canvas) return;

  var gl = canvas.getContext('webgl', { antialias: false, alpha: true, premultipliedAlpha: false })
        || canvas.getContext('experimental-webgl');

  if (!gl) { document.documentElement.classList.add('no-gl'); return; }

  var VERT = [
    'attribute vec2 p;',
    'varying vec2 vUv;',
    'void main(){',
    '  vUv = p * 0.5 + 0.5;',
    '  gl_Position = vec4(p, 0.0, 1.0);',
    '}'
  ].join('\n');

  var FRAG = [
    'precision highp float;',
    'varying vec2 vUv;',
    'uniform sampler2D uTex;',
    'uniform vec2 uRes;',
    'uniform vec2 uImg;',
    'uniform float uTime;',
    'uniform vec2 uMouse;',
    'uniform vec3 uRip[6];',
    '',
    'float hash(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }',
    '',
    'void main(){',
    '  vec2 p = vUv;',
    '  float ca = uRes.x / uRes.y;',
    '  float ia = uImg.x / uImg.y;',
    '  vec2 uv = p;',
    '  if (ca > ia) { uv.y = (p.y - 0.5) * (ia / ca) + 0.495; }',
    '  else         { uv.x = (p.x - 0.5) * (ca / ia) + 0.5; }',
    '',
    '  vec2 asp = vec2(ca, 1.0);',
    '  vec2 disp = vec2(0.0);',
    '  float crest = 0.0;',
    '',
    /* 鼠标处的持续透镜 */
    '  vec2 md = (p - uMouse) * asp;',
    '  float mdist = length(md);',
    '  float lens = exp(-mdist * mdist * 26.0) * 0.004;',
    '  disp += (md / (mdist + 1e-4)) * lens;',
    '',
    /* 涟漪环 */
    '  for (int i = 0; i < 6; i++) {',
    '    vec3 r = uRip[i];',
    '    if (r.z < 0.0) continue;',
    '    vec2 d = (p - r.xy) * asp;',
    '    float dist = length(d);',
    '    float rad = r.z * 0.62;',
    '    float x = dist - rad;',
    '    float ring = exp(-x * x * 78.0);',
    '    float decay = exp(-r.z * 1.55);',
    '    float amp = 0.0062 * decay;',
    '    float w = sin(x * 30.0) * ring * amp;',
    '    vec2 dir = d / (dist + 1e-4);',
    '    disp += dir * w;',
    '    disp += vec2(-dir.y, dir.x) * w * 0.38;',
    '    crest += ring * decay * 0.55;',
    '  }',
    '',
    /* 极轻的环境呼吸 */
    '  disp += vec2(sin(uv.y * 11.0 + uTime * 0.7), cos(uv.x * 9.0 - uTime * 0.55)) * 0.0011;',
    '',
    '  float dl = length(disp);',
    '  if (dl > 0.0085) disp = disp / dl * 0.0085;',
    '  vec2 suv = clamp(uv + disp, 0.001, 0.999);',
    '  vec3 col;',
    '  col.r = texture2D(uTex, clamp(uv + disp * 1.06, 0.001, 0.999)).r;',
    '  col.g = texture2D(uTex, clamp(uv + disp * 0.98, 0.001, 0.999)).g;',
    '  col.b = texture2D(uTex, clamp(uv + disp * 0.92, 0.001, 0.999)).b;',
    '',
    /* 涟漪高光 */
    '  col += vec3(0.72, 0.68, 1.0) * crest * 0.075;',
    '',
    /* 统一紫调 + 边缘压暗 */
    '  col = mix(col, vec3(0.556, 0.545, 0.878), 0.055);',
    '  float vig = smoothstep(1.32, 0.30, length((p - 0.5) * asp * 1.18));',
    '  col *= mix(0.80, 1.0, vig);',
    '',
    /* 颗粒 */
    '  float n = hash(gl_FragCoord.xy + fract(uTime)) - 0.5;',
    '  col += n * 0.016;',
    '',
    '  gl_FragColor = vec4(col, 1.0);',
    '}'
  ].join('\n');

  function compile(type, src) {
    var s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
      console.error(gl.getShaderInfoLog(s));
      return null;
    }
    return s;
  }

  var vs = compile(gl.VERTEX_SHADER, VERT);
  var fs = compile(gl.FRAGMENT_SHADER, FRAG);
  if (!vs || !fs) { document.documentElement.classList.add('no-gl'); return; }

  var prog = gl.createProgram();
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    console.error(gl.getProgramInfoLog(prog));
    document.documentElement.classList.add('no-gl');
    return;
  }
  gl.useProgram(prog);

  var buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  var loc = gl.getAttribLocation(prog, 'p');
  gl.enableVertexAttribArray(loc);
  gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);

  var uRes = gl.getUniformLocation(prog, 'uRes');
  var uImg = gl.getUniformLocation(prog, 'uImg');
  var uTime = gl.getUniformLocation(prog, 'uTime');
  var uMouse = gl.getUniformLocation(prog, 'uMouse');
  var uRip = gl.getUniformLocation(prog, 'uRip');
  var uTex = gl.getUniformLocation(prog, 'uTex');

  var tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE,
    new Uint8Array([139, 139, 224, 255]));
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.uniform1i(uTex, 0);

  /* GPU 重置 / 内存回收会丢掉上下文：退回 CSS 静态图，别留一张白屏 */
  canvas.addEventListener('webglcontextlost', function (e) {
    e.preventDefault();
    running = false;
    if (raf) { cancelAnimationFrame(raf); raf = null; }
    document.documentElement.classList.remove('gl-ready');
    document.documentElement.classList.add('no-gl');
  });

  var img = new Image();
  img.onload = function () {
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
    gl.uniform2f(uImg, img.naturalWidth, img.naturalHeight);
    gl.uniform2f(uRes, canvas.width, canvas.height);
    document.documentElement.classList.add('gl-ready');
    start();
  };
  img.onerror = function () { document.documentElement.classList.add('no-gl'); };
  img.src = window.HERO_TEX || 'assets/img/bg-home.webp';

  var DPR = Math.min(window.devicePixelRatio || 1, 1.5);
  if (window.innerWidth * DPR > 2400) DPR = 2400 / window.innerWidth;

  function resize() {
    var w = Math.round(window.innerWidth * DPR);
    var h = Math.round(window.innerHeight * DPR);
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
      gl.viewport(0, 0, w, h);
      gl.uniform2f(uRes, w, h);
    }
  }
  window.addEventListener('resize', resize);
  resize();

  /* ---- 涟漪数据 ---- */
  var N = 6;
  var ripples = [];
  for (var i = 0; i < N; i++) ripples.push({ x: 0, y: 0, t: -1 });
  var cursor = 0;

  function spawn(x, y) {
    var r = ripples[cursor];
    r.x = x; r.y = y; r.t = 0;
    cursor = (cursor + 1) % N;
  }

  var mouse = { x: 0.5, y: 0.42, tx: 0.5, ty: 0.42 };
  var lastSpawn = 0;
  var lastPos = { x: 0, y: 0 };

  window.addEventListener('pointermove', function (e) {
    mouse.tx = e.clientX / window.innerWidth;
    mouse.ty = e.clientY / window.innerHeight;
    var now = performance.now();
    var dx = e.clientX - lastPos.x;
    var dy = e.clientY - lastPos.y;
    if (now - lastSpawn > 190 && dx * dx + dy * dy > 900) {
      spawn(mouse.tx, mouse.ty);
      lastSpawn = now;
      lastPos.x = e.clientX; lastPos.y = e.clientY;
    }
  }, { passive: true });

  window.addEventListener('pointerdown', function (e) {
    spawn(e.clientX / window.innerWidth, e.clientY / window.innerHeight);
    spawn(e.clientX / window.innerWidth + 0.006, e.clientY / window.innerHeight + 0.004);
  }, { passive: true });

  var t0 = performance.now();
  var raf = null;
  var running = true;

  function frame(now) {
    if (!running) return;
    var t = (now - t0) / 1000;

    mouse.x += (mouse.tx - mouse.x) * 0.06;
    mouse.y += (mouse.ty - mouse.y) * 0.06;

    var arr = new Float32Array(N * 3);
    for (var i = 0; i < N; i++) {
      var r = ripples[i];
      if (r.t >= 0) {
        r.t += 1 / 60;
        if (r.t > 2.6) r.t = -1;
      }
      arr[i * 3] = r.x;
      arr[i * 3 + 1] = r.y;
      arr[i * 3 + 2] = r.t;
    }

    gl.uniform3fv(uRip, arr);
    gl.uniform1f(uTime, t);
    gl.uniform2f(uMouse, mouse.x, mouse.y);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    raf = requestAnimationFrame(frame);
  }

  function start() {
    if (raf) return;
    t0 = performance.now();
    raf = requestAnimationFrame(frame);
    /* 开场自动两朵涟漪，让人一眼看出这是水 */
    setTimeout(function () { spawn(0.72, 0.38); }, 420);
    setTimeout(function () { spawn(0.30, 0.62); }, 1100);
  }

  document.addEventListener('visibilitychange', function () {
    if (document.hidden) { running = false; cancelAnimationFrame(raf); raf = null; }
    else { running = true; if (!raf) raf = requestAnimationFrame(frame); }
  });
})();
