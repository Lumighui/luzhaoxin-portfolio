/* 方法 / 实验 / 失败墙 / 附录 四页的 three.js 机器人（规格来自「提示词1.txt」）。
   滚动进度 → 机位：全身站在底座上（歪头）→ 头部特写 → 脸屏换成引号；指针与待机微动。
   窄屏（≤900px）不启动：正文表格优先，机器人只在宽屏右侧留白区出现。 */
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';

/* ---------- 进场动画：main 的直接子块进入视口后淡入（复用 style.css 的 .rv） ---------- */
if ('IntersectionObserver' in window && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
  const io = new IntersectionObserver(function (entries) {
    entries.forEach(function (e) {
      if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); }
    });
  }, { rootMargin: '0px 0px -12% 0px' });
  Array.prototype.forEach.call(document.querySelectorAll('main > *'), function (el, i) {
    if (el.hasAttribute('hidden') || el.classList.contains('apx-layout')) { return; }
    /* 首屏已可见的块不做淡入：机器人模块晚到时也不会把已经显示的内容抹掉 */
    if (el.getBoundingClientRect().top < window.innerHeight) { return; }
    el.classList.add('rv');
    if (i % 5) { el.classList.add('d' + (i % 5)); }
    io.observe(el);
  });
}

const canvas = document.getElementById('robot');
if (canvas && !window.matchMedia('(max-width:900px)').matches) {
  try { startRobot(canvas); } catch (err) { canvas.remove(); console.warn('机器人未启动：', err); }
}

function startRobot(canvas) {
  /* ---------- 渲染器 / 环境 / 灯光 ---------- */
  const renderer = new THREE.WebGLRenderer({ canvas: canvas, antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;

  const scene = new THREE.Scene();
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(renderer), 0.04).texture;

  const camera = new THREE.PerspectiveCamera(30, 1, 0.1, 100);

  scene.add(new THREE.HemisphereLight(0xfff6ee, 0xd9d2c8, 0.7));
  const key = new THREE.DirectionalLight(0xfff3e6, 1.7);
  key.position.set(-3, 5, 4);
  key.castShadow = true;
  key.shadow.mapSize.set(1024, 1024);
  key.shadow.radius = 6;
  key.shadow.bias = -0.0005;
  key.shadow.camera.left = -3; key.shadow.camera.right = 3;    // 阴影相机收紧到机器人范围，1024 贴图才够用
  key.shadow.camera.top = 4; key.shadow.camera.bottom = -4;
  key.shadow.camera.near = 1; key.shadow.camera.far = 20;
  key.shadow.camera.updateProjectionMatrix();
  scene.add(key);
  const rim = new THREE.DirectionalLight(0xfff0e6, 1.2);
  rim.position.set(4, 2, -4);
  scene.add(rim);
  const fill = new THREE.PointLight(0xff9a6a, 2.2, 6);
  fill.position.set(-3.2, 1.2, 0.6);
  scene.add(fill);

  /* ---------- 材质 ---------- */
  function phys(color, o) {
    return new THREE.MeshPhysicalMaterial(Object.assign({ color: color, envMapIntensity: 0.9 }, o));
  }
  const shell = phys(0xeeebe6, { roughness: 0.38, clearcoat: 0.45, clearcoatRoughness: 0.3 });
  const shellLight = phys(0xf8f6f2, { roughness: 0.34, clearcoat: 0.45, clearcoatRoughness: 0.3 });
  const joint = phys(0x1b1b1f, { roughness: 0.55, metalness: 0.3 });
  const deep = phys(0x0f0f12, { roughness: 0.6 });

  const ringCanvas = document.createElement('canvas');
  ringCanvas.width = ringCanvas.height = 1024;   // 特写时面框约占 500px，512 的贴图会发虚
  const rg = ringCanvas.getContext('2d');
  const cg = rg.createConicGradient(0, 512, 512);
  ['#ff3d8b', '#ff5a5f', '#ff8a3d', '#ffb347', '#ff8a3d', '#ff5a5f', '#ff3d8b'].forEach(function (c, i, a) {
    cg.addColorStop(i / (a.length - 1), c);
  });
  rg.fillStyle = cg;
  rg.fillRect(0, 0, 1024, 1024);
  const ringTex = new THREE.CanvasTexture(ringCanvas);
  ringTex.colorSpace = THREE.SRGBColorSpace;
  const ringMat = phys(0xffffff, { map: ringTex, emissive: 0xffffff, emissiveMap: ringTex, emissiveIntensity: 0.22,
    roughness: 0.5, clearcoat: 0.35 });

  /* ---------- 几何小工具 ---------- */
  function mesh(geo, m) {
    const x = new THREE.Mesh(geo, m);
    x.castShadow = true;
    return x;
  }
  function box(w, h, d, r) { return new RoundedBoxGeometry(w, h, d, 4, r); }
  function roundedRect(w, h, r) {          // 以原点为中心的圆角矩形
    const s = new THREE.Shape(), x = -w / 2, y = -h / 2;
    s.moveTo(x + r, y);
    s.lineTo(x + w - r, y); s.absarc(x + w - r, y + r, r, -Math.PI / 2, 0, false);
    s.lineTo(x + w, y + h - r); s.absarc(x + w - r, y + h - r, r, 0, Math.PI / 2, false);
    s.lineTo(x + r, y + h); s.absarc(x + r, y + h - r, r, Math.PI / 2, Math.PI, false);
    s.lineTo(x, y + r); s.absarc(x + r, y + r, r, Math.PI, Math.PI * 1.5, false);
    return s;
  }
  function fitUV(geo) {                    // UV 归一化到包围盒，贴图才铺满
    geo.computeBoundingBox();
    const b = geo.boundingBox, p = geo.attributes.position, uv = geo.attributes.uv;
    for (let i = 0; i < p.count; i++) {
      uv.setXY(i, (p.getX(i) - b.min.x) / (b.max.x - b.min.x), (p.getY(i) - b.min.y) / (b.max.y - b.min.y));
    }
  }

  /* ---------- 脸屏（512px canvas：两只眼睛 + 眨眼；末段换成引号） ---------- */
  const face = document.createElement('canvas');
  face.width = face.height = 512;
  const fc = face.getContext('2d');
  const faceTex = new THREE.CanvasTexture(face);
  faceTex.colorSpace = THREE.SRGBColorSpace;
  const screenMat = phys(0x050507, { roughness: 0.15, clearcoat: 1, clearcoatRoughness: 0.1,
    emissive: 0xffffff, emissiveMap: faceTex, emissiveIntensity: 1.6 });

  let faceMode = 'eyes', faceAlpha = 0, blinkAt = 2, blinkFrom = -1, faceDirty = true;
  function drawFace() {
    fc.globalAlpha = 1; fc.shadowBlur = 0; fc.fillStyle = '#000';
    fc.fillRect(0, 0, 512, 512);
    fc.globalAlpha = faceAlpha; fc.fillStyle = '#fff'; fc.shadowColor = '#fff'; fc.shadowBlur = 18;
    if (faceMode === 'quote') {
      fc.font = '900 560px "Arial Black", Arial, sans-serif';
      fc.textAlign = 'center'; fc.textBaseline = 'middle';
      fc.fillText('\u201C', 256, 400);
    } else {
      const k = blinkFrom < 0 ? 1 : 1 - 0.9 * Math.sin(Math.PI * Math.min(1, (clock.getElapsedTime() - blinkFrom) / 0.18));
      [[183, 254], [326, 251]].forEach(function (e) {   // 眼睛位置与大小按参考图实测
        fc.beginPath(); fc.ellipse(e[0], e[1], 32, 26 * k, 0, 0, Math.PI * 2); fc.fill();
      });
    }
    faceTex.needsUpdate = true;
  }

  /* ---------- 搭建 ---------- */
  const body = new THREE.Group();
  scene.add(body);

  const pedestal = mesh(box(1.7, 1.6, 1.7, 0.06), new THREE.MeshStandardMaterial({ color: 0x2a2928, roughness: 0.9 }));
  pedestal.position.y = -2.22;
  pedestal.castShadow = false;
  pedestal.receiveShadow = true;
  scene.add(pedestal);

  // 躯干
  const torso = mesh(box(1.22, 1.12, 0.92, 0.24), shell); torso.position.y = 0.05;
  const slab = mesh(box(1.1, 0.1, 0.8, 0.05), shellLight); slab.position.y = 0.63;
  const pelvis = mesh(box(1.0, 0.24, 0.7, 0.08), joint); pelvis.position.y = -0.62;
  const neck = mesh(new THREE.CylinderGeometry(0.2, 0.2, 0.22, 24), joint); neck.position.y = 0.78;
  body.add(torso, slab, pelvis, neck);
  [0xff8a3d, 0xff5a5f, 0xff3d8b].forEach(function (c, i) {
    const led = new THREE.Mesh(new THREE.SphereGeometry(0.035, 16, 12), new THREE.MeshBasicMaterial({ color: c }));
    led.position.set(-0.12 + i * 0.12, 0.34, 0.47);
    body.add(led);
  });
  [-1, 1].forEach(function (s) {
    const slot = mesh(box(0.1, 0.34, 0.04, 0.02), deep); slot.position.set(s * 0.3, -0.1, 0.46);
    const lip = mesh(new THREE.TorusGeometry(0.07, 0.02, 8, 20, Math.PI), joint); lip.position.set(s * 0.3, 0.09, 0.47);
    body.add(slot, lip);
  });

  // 腿
  [-1, 1].forEach(function (s) {
    const hip = mesh(new THREE.SphereGeometry(0.13, 20, 14), joint); hip.position.set(s * 0.3, -0.74, 0);
    const leg = mesh(box(0.3, 0.5, 0.32, 0.08), shell); leg.position.set(s * 0.3, -1.0, 0);
    const ankle = mesh(new THREE.SphereGeometry(0.1, 16, 12), joint); ankle.position.set(s * 0.3, -1.26, 0);
    const foot = mesh(box(0.42, 0.16, 0.6, 0.06), shellLight); foot.position.set(s * 0.3, -1.34, 0.06);
    body.add(hip, leg, ankle, foot);
  });

  // 手臂
  const arms = [];
  [-1, 1].forEach(function (s) {
    const shoulder = new THREE.Group();
    shoulder.position.set(s * 0.72, 0.42, 0);
    shoulder.rotation.z = s * 0.16;
    const ball = mesh(new THREE.SphereGeometry(0.16, 20, 14), joint);
    const upper = mesh(box(0.26, 0.5, 0.26, 0.08), shell); upper.position.y = -0.3;
    const elbow = mesh(new THREE.SphereGeometry(0.13, 16, 12), joint); elbow.position.y = -0.6;
    const forearm = new THREE.Group(); forearm.position.y = -0.6; forearm.rotation.x = -0.35;
    const lower = mesh(box(0.24, 0.44, 0.24, 0.08), shell); lower.position.y = -0.25;
    const hand = mesh(box(0.26, 0.2, 0.26, 0.06), shellLight); hand.position.y = -0.55;
    const thumb = mesh(box(0.08, 0.14, 0.1, 0.03), shellLight); thumb.position.set(-s * 0.16, -0.52, 0.08);
    forearm.add(lower, hand, thumb);
    shoulder.add(ball, upper, elbow, forearm);
    body.add(shoulder);
    arms.push({ shoulder: shoulder, forearm: forearm, side: s });
  });

  // 头：枢轴在 y .78，头心再往上 .78
  const head = new THREE.Group();
  head.position.y = 0.78;
  body.add(head);
  const skull = mesh(box(1.5, 1.42, 1.3, 0.2), shell); skull.position.set(0, 0.78, -0.1);
  const backBlock = mesh(box(1.28, 1.14, 0.9, 0.12), deep); backBlock.position.set(0, 0.78, -0.42);
  head.add(skull, backBlock);
  let seed = 7;
  function rnd() { seed = (seed * 16807) % 2147483647; return seed / 2147483647; }
  for (let i = 0; i < 26; i++) {          // 背板上的小电路条
    const bar = mesh(new THREE.BoxGeometry(0.04 + rnd() * 0.12, 0.02 + rnd() * 0.03, 0.02), joint);
    bar.position.set(-0.56 + rnd() * 1.12, 0.28 + rnd() * 1.0, -0.88);
    head.add(bar);
  }
  const frame = roundedRect(1.5, 1.44, 0.3);
  frame.holes.push(roundedRect(1.04, 0.965, 0.2));   // 内孔 / 脸屏比例按参考图实测（脸屏约占面框外宽的 0.49）
  const ringGeo = new THREE.ExtrudeGeometry(frame, { depth: 0.1, bevelEnabled: true, bevelThickness: 0.03,
    bevelSize: 0.03, bevelSegments: 3, curveSegments: 16 });
  fitUV(ringGeo);
  const ring = mesh(ringGeo, ringMat); ring.position.set(0, 0.78, 0.6);          // 脸框 / 白边 / 脸屏都要对齐头心 y .78
  const bezel = mesh(new THREE.ShapeGeometry(roundedRect(1.08, 1.02, 0.18), 16), shellLight); bezel.position.set(0, 0.78, 0.62);
  const screenGeo = new THREE.ShapeGeometry(roundedRect(0.73, 0.725, 0.12), 16);
  fitUV(screenGeo);
  const screen = new THREE.Mesh(screenGeo, screenMat); screen.position.set(0, 0.78, 0.66);
  head.add(ring, bezel, screen);
  [-1, 1].forEach(function (s) {
    const ear = mesh(new THREE.CylinderGeometry(0.22, 0.22, 0.12, 32), shell);
    ear.rotation.z = Math.PI / 2;
    ear.position.set(s * 0.79, 0.78, -0.1);
    const cap = mesh(new THREE.CylinderGeometry(0.14, 0.14, 0.04, 32), shellLight);
    cap.rotation.z = Math.PI / 2;
    cap.position.set(s * 0.86, 0.78, -0.1);
    head.add(ear, cap);
  });

  /* ---------- 布局：机器人放在正文右侧的留白区 ---------- */
  let fit = 1;
  function layout() {
    const w = canvas.clientWidth, h = canvas.clientHeight;   // 画布随滚动条让出的宽度，避免横向压扁
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    const main = document.querySelector('main');
    const left = main ? Math.min(w, main.getBoundingClientRect().right) : w;
    const zone = Math.max(0, w - left);
    camera.setViewOffset(w, h, -(left + zone / 2 - w / 2), 0, w, h);
    fit = Math.min(1.6, Math.max(1, 0.53 * h / Math.max(160, zone - 30)));   // 特写时头部约占 0.5h 宽，留白区放不下就拉远
  }

  /* ---------- 滚动 / 指针 ---------- */
  let p = 0, target = 0, px = 0, py = 0, tx = 0, ty = 0;
  function onScroll() {
    const max = document.documentElement.scrollHeight - window.innerHeight;
    target = max > 0 ? Math.min(2, Math.max(0, 2 * window.scrollY / max)) : 0;
  }
  window.addEventListener('scroll', onScroll, { passive: true });
  window.addEventListener('pointermove', function (e) {
    tx = e.clientX / window.innerWidth * 2 - 1;
    ty = e.clientY / window.innerHeight * 2 - 1;
  }, { passive: true });
  window.addEventListener('resize', function () { layout(); onScroll(); });
  layout();
  onScroll();

  /* ---------- 逐帧 ---------- */
  const clock = new THREE.Clock();
  const ease = function (t) { return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2; };
  const mix = function (a, b, t) { return a + (b - a) * t; };
  renderer.setAnimationLoop(function () {
    const t = clock.getElapsedTime();
    p += (target - p) * 0.08;
    px += (tx - px) * 0.06;
    py += (ty - py) * 0.06;
    const e = ease(Math.min(1, p));           // 0 = 全身，1 = 头部特写（p 到 2 保持特写）

    camera.position.set(px * 0.25, mix(1.1, 1.95, e) - py * 0.1, mix(11.6, 6.9, e) * fit);
    camera.lookAt(0, mix(0.55, 1.72, e), 0);

    body.rotation.y = mix(-0.42, -0.2, e) + px * 0.12;
    body.position.y = Math.sin(1.4 * t) * 0.02;
    head.rotation.set(mix(0.16, 0.04, e) + py * 0.18 + Math.sin(0.9 * t) * 0.02,
                      mix(-0.6, -0.06, e) + px * 0.45,
                      mix(0.22, 0, e) + Math.sin(0.7 * t) * 0.02);
    arms.forEach(function (a) {
      a.shoulder.rotation.x = Math.sin(1.4 * t + a.side) * 0.05;
      a.forearm.rotation.x = -0.35 + Math.sin(1.4 * t + a.side) * 0.06;
    });

    const mode = p > 1.55 ? 'quote' : 'eyes';
    if (mode !== faceMode) { faceMode = mode; faceAlpha = 0; faceDirty = true; }
    if (faceAlpha < 1) { faceAlpha = Math.min(1, faceAlpha + 0.05); faceDirty = true; }
    if (t > blinkAt) { blinkFrom = t; blinkAt = t + 2.5 + Math.random() * 3; }
    if (blinkFrom >= 0) { if (t - blinkFrom > 0.18) { blinkFrom = -1; } faceDirty = true; }
    if (faceDirty) { drawFace(); faceDirty = false; }

    renderer.render(scene, camera);
  });
}
