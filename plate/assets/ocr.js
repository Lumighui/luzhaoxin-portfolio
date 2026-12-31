/* 三视角识别（浏览器内实时跑）：
   视角、参数、模型与解码口径全部照抄项目现有实现，不做简化——
     视角      src/d2_views.py  FINAL = v0 原图 / v4 中值3+CLAHE / v5 补边4px
     CLAHE     src/enhance.py   clipLimit 1.5，tileGridSize (4,2)，作用在 LAB 的 L 通道
     识别器    src/eval.py      RapidOCR 识别分支 ch_PP-OCRv3_rec_infer.onnx，rec_img_shape [3,48,320]
     解码      CTCLabelDecode   去 blank、去重复字符、把握分 = 选中字符概率均值（分母 +1）
     归一化    normalize()      大写后只留 0-9 / A-Z / 汉字
   差异仅在运行环境：OpenCV 的图像算子换成等价的 JS 实现（见各函数注释）。 */
import { KEYS } from './model/keys.js';

const ORT_URL = new URL('./ort/ort.bundle.min.js', import.meta.url).href;
const WASM_URL = new URL('./ort/ort-wasm-simd-threaded.wasm', import.meta.url).href;
const MODEL_URL = new URL('./model/ch_PP-OCRv3_rec_infer.onnx', import.meta.url).href;

const REC_H = 48;                      // rec_img_shape = [3, 48, 320]；宽度按图片宽高比动态取
const CLAHE_CLIP = 1.5, TILES_X = 4, TILES_Y = 2, BINS = 256;
const XN = 0.950456, YN = 1, ZN = 1.088754;   // cv2.cvtColor 的 D65 白点

export const VIEWS = [
  { key: 'v0_orig', name: '原图' },
  { key: 'v4_med3_clahe', name: '中值3+CLAHE' },
  { key: 'v5_pad4', name: '补边4px' }
];

export function normalize(text) {
  return String(text || '').toUpperCase().replace(/[^0-9A-Z\u4e00-\u9fa5]/g, '');
}

/* ---------- 模型与运行时（按需加载一次，失败可重试） ---------- */
let engineP = null;
export function ensureModel() {
  if (!engineP) {
    engineP = (async function () {
      const ort = await import(ORT_URL);
      ort.env.wasm.numThreads = 1;                       // 静态托管没有 COOP/COEP，单线程跑
      const [wasm, model] = await Promise.all([
        fetch(WASM_URL).then(function (r) { if (!r.ok) { throw new Error('识别运行时下载失败（' + r.status + '）'); } return r.arrayBuffer(); }),
        fetch(MODEL_URL).then(function (r) { if (!r.ok) { throw new Error('识别模型下载失败（' + r.status + '）'); } return r.arrayBuffer(); })
      ]);
      ort.env.wasm.wasmBinary = wasm;
      const session = await ort.InferenceSession.create(model, { executionProviders: ['wasm'] });
      return { ort: ort, session: session };
    })();
    engineP.catch(function () { engineP = null; });
  }
  return engineP;
}

/* ---------- 读图 ---------- */
export async function decodeImage(blob) {
  const url = URL.createObjectURL(blob);
  try {
    const el = new Image();
    el.src = url;
    await el.decode();
    const w = el.naturalWidth, h = el.naturalHeight;
    if (!w || !h) { throw new Error('图片尺寸为 0'); }
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(el, 0, 0);
    const rgba = ctx.getImageData(0, 0, w, h).data;
    const d = new Uint8Array(w * h * 3);
    for (let i = 0, j = 0, n = w * h; i < n; i++, j += 3) {   // RGBA → BGR；透明像素按白底合成
      const a = rgba[i * 4 + 3] / 255, k = 255 * (1 - a);
      d[j] = Math.round(rgba[i * 4 + 2] * a + k);
      d[j + 1] = Math.round(rgba[i * 4 + 1] * a + k);
      d[j + 2] = Math.round(rgba[i * 4] * a + k);
    }
    return { w: w, h: h, d: d };
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function toCanvas(img) {
  const c = document.createElement('canvas');
  c.width = img.w; c.height = img.h;
  const ctx = c.getContext('2d');
  const out = ctx.createImageData(img.w, img.h);
  for (let i = 0, j = 0, n = img.w * img.h; i < n; i++, j += 3) {
    out.data[i * 4] = img.d[j + 2]; out.data[i * 4 + 1] = img.d[j + 1];
    out.data[i * 4 + 2] = img.d[j]; out.data[i * 4 + 3] = 255;
  }
  ctx.putImageData(out, 0, 0);
  return c;
}

/* ---------- 视角变换 ---------- */
function clampInt(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }

/* cv2.medianBlur(img, 3)：逐通道 3x3 中值，边界按复制取值 */
function median3(img) {
  const w = img.w, h = img.h, src = img.d, out = new Uint8Array(src.length), win = new Uint8Array(9);
  for (let y = 0; y < h; y++) {
    const y0 = clampInt(y - 1, 0, h - 1), y1 = y, y2 = clampInt(y + 1, 0, h - 1);
    for (let x = 0; x < w; x++) {
      const x0 = clampInt(x - 1, 0, w - 1), x1 = x, x2 = clampInt(x + 1, 0, w - 1);
      const a = (y0 * w + x0) * 3, b = (y0 * w + x1) * 3, c = (y0 * w + x2) * 3,
            d = (y1 * w + x0) * 3, e = (y1 * w + x1) * 3, f = (y1 * w + x2) * 3,
            g = (y2 * w + x0) * 3, hh = (y2 * w + x1) * 3, i = (y2 * w + x2) * 3;
      for (let ch = 0; ch < 3; ch++) {
        win[0] = src[a + ch]; win[1] = src[b + ch]; win[2] = src[c + ch];
        win[3] = src[d + ch]; win[4] = src[e + ch]; win[5] = src[f + ch];
        win[6] = src[g + ch]; win[7] = src[hh + ch]; win[8] = src[i + ch];
        for (let p = 1; p < 9; p++) { const v = win[p]; let q = p - 1; while (q >= 0 && win[q] > v) { win[q + 1] = win[q]; q--; } win[q + 1] = v; }
        out[e + ch] = win[4];
      }
    }
  }
  return { w: w, h: h, d: out };
}

/* cv2.createCLAHE(clipLimit=1.5, tileGridSize=(4,2)).apply(L)，逐行照 modules/imgproc/src/clahe.cpp：
   尺寸不能整除时先 BORDER_REFLECT_101 补到整除 → 每块直方图按 clipLimit*tilePixels/256 截断并回填
   → 以瓦片中心（-0.5）为节点做双线性插值；全程 float32，saturate_cast 用银行家舍入 */
function reflect101(i, n) {
  if (n === 1) { return 0; }
  while (i < 0 || i >= n) { i = i < 0 ? -i : 2 * (n - 1) - i; }
  return i;
}
function roundHalfEven(v) {
  const f = Math.floor(v), d = v - f;
  if (d > 0.5) { return f + 1; }
  if (d < 0.5) { return f; }
  return f % 2 === 0 ? f : f + 1;
}
function clahe(L, w, h) {
  // cv2 5.1：两维都整除才不补；只要有一维不整除，两维都补到整除（已整除的那维补一整块）
  const bothDiv = w % TILES_X === 0 && h % TILES_Y === 0;
  const right = bothDiv ? 0 : TILES_X - (w % TILES_X), bottom = bothDiv ? 0 : TILES_Y - (h % TILES_Y);
  const pw = w + right, ph = h + bottom, tw = pw / TILES_X, th = ph / TILES_Y, tileTotal = tw * th;
  const P = new Uint8Array(pw * ph);                       // 补边后的 L（仅用于统计直方图）
  for (let y = 0; y < ph; y++) {
    const sy = reflect101(y, h);
    for (let x = 0; x < pw; x++) { P[y * pw + x] = L[sy * w + reflect101(x, w)]; }
  }
  const clip = Math.max(1, Math.trunc(CLAHE_CLIP * tileTotal / BINS));
  const lutScale = Math.fround((BINS - 1) / tileTotal);
  const luts = new Uint8Array(TILES_X * TILES_Y * BINS);
  for (let ty = 0; ty < TILES_Y; ty++) {
    for (let tx = 0; tx < TILES_X; tx++) {
      const hist = new Int32Array(BINS);
      for (let y = ty * th; y < (ty + 1) * th; y++) {
        for (let x = tx * tw; x < (tx + 1) * tw; x++) { hist[P[y * pw + x]]++; }
      }
      let clipped = 0;
      for (let b = 0; b < BINS; b++) { if (hist[b] > clip) { clipped += hist[b] - clip; hist[b] = clip; } }
      const batch = Math.floor(clipped / BINS), residual = clipped - batch * BINS;
      for (let b = 0; b < BINS; b++) { hist[b] += batch; }
      if (residual) {
        const step = Math.max(Math.floor(BINS / residual), 1);
        for (let b = 0, r = residual; b < BINS && r > 0; b += step, r--) { hist[b]++; }
      }
      let sum = 0;
      const base = (ty * TILES_X + tx) * BINS;
      for (let b = 0; b < BINS; b++) {
        sum += hist[b];
        const v = roundHalfEven(Math.fround(sum * lutScale));
        luts[base + b] = v < 0 ? 0 : (v > 255 ? 255 : v);
      }
    }
  }
  const ind1 = new Int32Array(w), ind2 = new Int32Array(w), xa = new Float32Array(w), xa1 = new Float32Array(w);
  const invTw = Math.fround(1 / tw);
  for (let x = 0; x < w; x++) {
    const txf = Math.fround(Math.fround(x * invTw) - 0.5);
    const t1 = Math.floor(txf), t2 = t1 + 1;
    xa[x] = Math.fround(txf - t1);
    xa1[x] = Math.fround(1 - xa[x]);
    ind1[x] = Math.max(t1, 0) * BINS;
    ind2[x] = Math.min(t2, TILES_X - 1) * BINS;
  }
  const out = new Uint8Array(w * h), invTh = Math.fround(1 / th);
  for (let y = 0; y < h; y++) {
    const tyf = Math.fround(Math.fround(y * invTh) - 0.5);
    const r1 = Math.floor(tyf), r2 = r1 + 1;
    const ya = Math.fround(tyf - r1), ya1 = Math.fround(1 - ya);
    const row1 = Math.max(r1, 0) * TILES_X * BINS, row2 = Math.min(r2, TILES_Y - 1) * TILES_X * BINS;
    for (let x = 0; x < w; x++) {
      const v = L[y * w + x], a = ind1[x] + v, b = ind2[x] + v;
      const top = Math.fround(Math.fround(luts[row1 + a] * xa1[x]) + Math.fround(luts[row1 + b] * xa[x]));
      const bot = Math.fround(Math.fround(luts[row2 + a] * xa1[x]) + Math.fround(luts[row2 + b] * xa[x]));
      const res = roundHalfEven(Math.fround(Math.fround(top * ya1) + Math.fround(bot * ya)));
      out[y * w + x] = res < 0 ? 0 : (res > 255 ? 255 : res);
    }
  }
  return out;
}

const SRGB2LIN = new Float32Array(256);
for (let i = 0; i < 256; i++) {
  const x = i / 255;
  SRGB2LIN[i] = x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
}
const LIN2SRGB = new Uint8Array(4097);
for (let i = 0; i <= 4096; i++) {
  const x = i / 4096, s = x <= 0.0031308 ? 12.92 * x : 1.055 * Math.pow(x, 1 / 2.4) - 0.055;
  LIN2SRGB[i] = Math.max(0, Math.min(255, Math.round(s * 255)));
}
function labF(t) { return t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116; }
function labFinv(t) { const t3 = t * t * t; return t3 > 0.008856 ? t3 : (t - 16 / 116) / 7.787; }

/* cv2.cvtColor(BGR2LAB)（8 位口径：L 缩放到 0~255，a/b 加 128） */
function toLab(img) {
  const n = img.w * img.h, src = img.d;
  const L = new Uint8Array(n), A = new Uint8Array(n), B = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const r = SRGB2LIN[src[i * 3 + 2]], g = SRGB2LIN[src[i * 3 + 1]], b = SRGB2LIN[src[i * 3]];
    const fx = labF((0.412453 * r + 0.357580 * g + 0.180423 * b) / XN);
    const fy = labF((0.212671 * r + 0.715160 * g + 0.072169 * b) / YN);
    const fz = labF((0.019334 * r + 0.119193 * g + 0.950227 * b) / ZN);
    L[i] = Math.max(0, Math.min(255, Math.round((116 * fy - 16) * 255 / 100)));
    A[i] = Math.max(0, Math.min(255, Math.round(500 * (fx - fy) + 128)));
    B[i] = Math.max(0, Math.min(255, Math.round(200 * (fy - fz) + 128)));
  }
  return { L: L, A: A, B: B };
}

/* cv2.cvtColor(LAB2BGR) */
function fromLab(lab, L, w, h) {
  const n = w * h, out = new Uint8Array(n * 3);
  for (let i = 0; i < n; i++) {
    const fy = (L[i] * 100 / 255 + 16) / 116;
    const fx = (lab.A[i] - 128) / 500 + fy, fz = fy - (lab.B[i] - 128) / 200;
    const X = XN * labFinv(fx), Y = YN * labFinv(fy), Z = ZN * labFinv(fz);
    out[i * 3] = LIN2SRGB[clampIdx(0.055648 * X - 0.204043 * Y + 1.057311 * Z)];
    out[i * 3 + 1] = LIN2SRGB[clampIdx(-0.969256 * X + 1.875992 * Y + 0.041556 * Z)];
    out[i * 3 + 2] = LIN2SRGB[clampIdx(3.240479 * X - 1.537150 * Y - 0.498535 * Z)];
  }
  return { w: w, h: h, d: out };
}
function clampIdx(v) { const i = Math.round(v * 4096); return i < 0 ? 0 : (i > 4096 ? 4096 : i); }

/* src/enhance.py 的 enhance()：BGR → LAB，CLAHE 作用在 L，再 LAB → BGR */
function enhance(img) {
  const lab = toLab(img);
  return fromLab(lab, clahe(lab.L, img.w, img.h), img.w, img.h);
}

/* cv2.copyMakeBorder(img, 3, 3, 4, 4, BORDER_REPLICATE) */
function pad4(img) {
  const w = img.w, h = img.h, w2 = w + 8, h2 = h + 6, out = new Uint8Array(w2 * h2 * 3);
  for (let y = 0; y < h2; y++) {
    const sy = clampInt(y - 3, 0, h - 1);
    for (let x = 0; x < w2; x++) {
      const sx = clampInt(x - 4, 0, w - 1), s = (sy * w + sx) * 3, t = (y * w2 + x) * 3;
      out[t] = img.d[s]; out[t + 1] = img.d[s + 1]; out[t + 2] = img.d[s + 2];
    }
  }
  return { w: w2, h: h2, d: out };
}

const VIEW_FN = { v0_orig: function (im) { return im; }, v4_med3_clahe: function (im) { return enhance(median3(im)); }, v5_pad4: pad4 };

/* TextRecognizer.resize_norm_img（单张输入：max_wh_ratio = w / h），cv2.resize 默认双线性 */
function resizeNorm(img) {
  const ratio = img.w / img.h;
  const W = Math.trunc(REC_H * ratio);
  const resizedW = Math.ceil(REC_H * ratio) > W ? W : Math.ceil(REC_H * ratio);
  const out = new Float32Array(3 * REC_H * W);
  const sx = img.w / resizedW, sy = img.h / REC_H;
  for (let y = 0; y < REC_H; y++) {
    const fy = Math.max(0, (y + 0.5) * sy - 0.5);
    const y0 = Math.min(Math.floor(fy), img.h - 1), y1 = Math.min(y0 + 1, img.h - 1), wy = fy - Math.floor(fy);
    for (let x = 0; x < resizedW; x++) {
      const fx = Math.max(0, (x + 0.5) * sx - 0.5);
      const x0 = Math.min(Math.floor(fx), img.w - 1), x1 = Math.min(x0 + 1, img.w - 1), wx = fx - Math.floor(fx);
      for (let c = 0; c < 3; c++) {
        const p00 = img.d[(y0 * img.w + x0) * 3 + c], p01 = img.d[(y0 * img.w + x1) * 3 + c];
        const p10 = img.d[(y1 * img.w + x0) * 3 + c], p11 = img.d[(y1 * img.w + x1) * 3 + c];
        const v = (p00 * (1 - wx) + p01 * wx) * (1 - wy) + (p10 * (1 - wx) + p11 * wx) * wy;
        out[c * REC_H * W + y * W + x] = (v / 255 - 0.5) / 0.5;
      }
    }
  }
  return { data: out, W: W };
}

/* CTCLabelDecode：跳过 blank(0) 与相邻重复下标；把握分 = 选中字符概率之和 / (字符数 + 1) */
function decode(data, T, C) {
  const chars = [], confs = [];
  let prev = -1;
  for (let t = 0; t < T; t++) {
    let best = 0, bp = -1;
    for (let c = 0; c < C; c++) { const p = data[t * C + c]; if (p > bp) { bp = p; best = c; } }
    if (best !== 0 && best !== prev) { chars.push(KEYS[best]); confs.push(bp); }
    prev = best;
  }
  let sum = 1e-50;
  for (let i = 0; i < confs.length; i++) { sum += confs[i]; }
  return { text: normalize(chars.join('')), score: sum / (confs.length + 1) };
}

/* 跑三视角；onStep(viewIndex, 'run' | 'done') 用于进度展示 */
export async function recognize(img, onStep) {
  const eng = await ensureModel();
  const results = [];
  for (let i = 0; i < VIEWS.length; i++) {
    if (onStep) { onStep(i, 'run'); }
    let r;
    try {
      const view = VIEW_FN[VIEWS[i].key](img);
      const norm = resizeNorm(view);
      const feeds = {};
      feeds[eng.session.inputNames[0]] = new eng.ort.Tensor('float32', norm.data, [1, 3, REC_H, norm.W]);
      const outs = await eng.session.run(feeds);
      const o = outs[eng.session.outputNames[0]];
      const C = KEYS.length, T = o.data.length / C;
      const d = decode(o.data, T, C);
      r = { key: VIEWS[i].key, name: VIEWS[i].name, text: d.text, score: d.score, view: view };
    } catch (e) {                                     // 单个视角失败不中断其余视角：记为识别失败，交给规则判断
      r = { key: VIEWS[i].key, name: VIEWS[i].name, text: '', score: 0, view: null,
            error: e && e.message ? e.message : String(e) };
    }
    results.push(r);
    if (onStep) { onStep(i, r.error ? 'fail' : 'done'); }
  }
  return results;
}

/* 规则 D（src/reject_eval.py）：三个视角答案去重后只剩一个 → 一致。
   任一视角识别失败、结果为空或无法判断时没有可比对的答案，按不一致处理（转人工）。 */
export function agree(results) {
  const texts = results.map(function (r) { return r.text; });
  return texts.every(function (t) { return !!t; }) && new Set(texts).size === 1;
}
