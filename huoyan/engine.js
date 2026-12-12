/* ============================================================
   火眼金睛 · 浏览器端实时车牌识别引擎 (v2)
   ------------------------------------------------------------
   全流程纯前端，无后端、无模型权重下载：
     质量预检 → 车牌定位（颜色先验 + 边缘兜底）→ 角度矫正
     → 多假设二值化 → 垂直投影切分 → 模板匹配识别
     → 版式约束纠错 → 场景阈值决策

   与 v1（离线回放 Python 结果）的区别：这里每一个数字都是当前
   这张图当场算出来的，所以用户可以上传自己的照片。
   ============================================================ */
(function (root) {
  'use strict';

  /* ---------------------------------------------------------- 字符集 */
  var PROVINCE = '京津冀晋蒙辽吉黑沪苏浙皖闽赣鲁豫鄂湘粤桂琼渝川贵云藏陕甘青宁新';
  /* 版式先验：使 / 领 是唯一出现在首位的非省份字（使领馆牌）；
     警 / 学 / 挂 / 港 / 澳 只会出现在末位（京A1234警、粤A1234学…）。
     早先把它们混进首位候选集，会把「皖」读成「警」——字形确实像，
     但版式上根本不该出现在这个位置。这是纯规则就能避免的错。 */
  var EMBASSY = '使领';
  var SUFFIX = '学警挂港澳';
  var LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ';      // 车牌不用 I / O
  var DIGITS = '0123456789';
  var ALNUM = DIGITS + LETTERS;

  var POS0 = PROVINCE + EMBASSY;
  var POS1 = LETTERS;
  var POSN = ALNUM;
  var POSLAST = ALNUM + SUFFIX;                  // 仅 7 位牌的末位放开

  /* 形近字混淆表：只在「该位不合法」时才会用到，绝不全局替换 */
  var CONFUSE = {
    '0': 'OQD', 'O': '0QD', 'Q': '0O', 'D': '0O',
    '1': 'IL7', 'I': '1L7', 'L': '1I', '7': '1T',
    '8': 'B6', 'B': '8', '6': '8G', 'G': '6C',
    '2': 'Z', 'Z': '2', '5': 'S', 'S': '5',
    '4': 'A', 'A': '4', '9': 'g', 'H': 'N', 'N': 'H',
    'M': 'N', 'U': 'V', 'V': 'U', 'C': 'G', 'T': 'F', 'E': 'F'
  };

  /* ---------------------------------------------------------- 场景参数
     这就是「换场景 = 换模型参数」的那张表。切场景时真正参与计算的
     是这些数字，不是装饰。 */
  var SCENARIOS = {
    checkpoint: {
      key: 'checkpoint',
      name: '卡口 / 执法取证',
      desc: '高速卡口、违章抓拍，结果用于执法',
      cost_ratio: 10.0,
      conf_threshold: 0.88,
      min_plate_height: 24,
      max_plates: 3,
      accept_ambiguous: false,
      angle_tolerance: 18,
      colors: ['blue', 'yellow'],
      variants: 2,
      sharpen: 0.35,
      min_char_conf: 0.62,
      target_er: 0.003,
      target_rr: 0.03,
      business_logic: '错一个牌号可能误伤车主，宁可放弃 3% 的识别交由人工复核'
    },
    parking: {
      key: 'parking',
      name: '停车场 / 无人值守',
      desc: '出入口闸机，识别不出可二次抓拍',
      cost_ratio: 4.0,
      conf_threshold: 0.84,
      min_plate_height: 24,
      max_plates: 1,
      accept_ambiguous: false,
      angle_tolerance: 25,
      colors: ['blue', 'yellow', 'green'],
      variants: 3,
      sharpen: 0.55,
      min_char_conf: 0.5,
      target_er: 0.005,
      target_rr: 0.05,
      business_logic: '识别不出能重拍重试，错放车辆是硬性收入损失'
    },
    handheld: {
      key: 'handheld',
      name: '手持抓拍 / APP 查询',
      desc: '用户手机拍照上传，结果给人看',
      cost_ratio: 1.6,
      conf_threshold: 0.62,
      min_plate_height: 16,
      max_plates: 1,
      accept_ambiguous: true,
      angle_tolerance: 40,
      colors: ['blue', 'yellow', 'green', 'white'],
      variants: 4,
      sharpen: 0.8,
      min_char_conf: 0.32,
      target_er: 0.02,
      target_rr: 0.02,
      business_logic: '用户能目视纠错，返回空白页才是差体验'
    },
    archive: {
      key: 'archive',
      name: '批量归档 / 事后复核',
      desc: '离线批量处理，有人工兜底',
      cost_ratio: 2.5,
      conf_threshold: 0.70,
      min_plate_height: 20,
      max_plates: 4,
      accept_ambiguous: true,
      angle_tolerance: 32,
      colors: ['blue', 'yellow', 'green', 'white'],
      variants: 3,
      sharpen: 0.6,
      min_char_conf: 0.4,
      target_er: 0.005,
      target_rr: 0.01,
      business_logic: '不确定的进复核队列，不直接丢弃，也不直接采信'
    }
  };

  /* ---------------------------------------------------------- 小工具 */
  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
  function now() { return (root.performance && performance.now) ? performance.now() : Date.now(); }

  function makeCanvas(w, h) {
    var c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(w));
    c.height = Math.max(1, Math.round(h));
    return c;
  }

  function toGray(img, w, h) {
    var g = new Float32Array(w * h);
    var d = img.data;
    for (var i = 0, p = 0; i < g.length; i++, p += 4) {
      g[i] = 0.299 * d[p] + 0.587 * d[p + 1] + 0.114 * d[p + 2];
    }
    return g;
  }

  /* 1 维窗口最大值 / 最小值滤波，可分离，够快也够用来做形态学 */
  function windowFilter(src, w, h, r, isMax, horizontal) {
    var out = new Uint8Array(w * h);
    if (horizontal) {
      for (var y = 0; y < h; y++) {
        var row = y * w;
        for (var x = 0; x < w; x++) {
          var v = isMax ? 0 : 255;
          var x0 = Math.max(0, x - r), x1 = Math.min(w - 1, x + r);
          for (var k = x0; k <= x1; k++) {
            var s = src[row + k];
            if (isMax ? s > v : s < v) v = s;
          }
          out[row + x] = v;
        }
      }
    } else {
      for (var x2 = 0; x2 < w; x2++) {
        for (var y2 = 0; y2 < h; y2++) {
          var v2 = isMax ? 0 : 255;
          var y0 = Math.max(0, y2 - r), y1 = Math.min(h - 1, y2 + r);
          for (var k2 = y0; k2 <= y1; k2++) {
            var s2 = src[k2 * w + x2];
            if (isMax ? s2 > v2 : s2 < v2) v2 = s2;
          }
          out[y2 * w + x2] = v2;
        }
      }
    }
    return out;
  }

  function close(mask, w, h, r) {
    var a = windowFilter(mask, w, h, r, true, true);
    a = windowFilter(a, w, h, r, true, false);
    a = windowFilter(a, w, h, r, false, true);
    a = windowFilter(a, w, h, r, false, false);
    return a;
  }

  /* 横向拉长：让车牌内部的字符缝隙被填平，整块牌变成一个连通域 */
  function closeH(mask, w, h, r) {
    var a = windowFilter(mask, w, h, r, true, true);
    return windowFilter(a, w, h, r, false, true);
  }

  /* ---------------------------------------------------------- 连通域 */
  function label(mask, w, h, minArea) {
    var seen = new Uint8Array(w * h);
    var stack = new Int32Array(w * h);
    var comps = [];
    for (var i = 0; i < w * h; i++) {
      if (!mask[i] || seen[i]) continue;
      var sp = 0;
      stack[sp++] = i;
      seen[i] = 1;
      var area = 0, x0 = w, y0 = h, x1 = 0, y1 = 0, sumX = 0, sumY = 0, sumXX = 0, sumYY = 0, sumXY = 0;
      while (sp > 0) {
        var p = stack[--sp];
        var px = p % w, py = (p / w) | 0;
        area++;
        if (px < x0) x0 = px; if (px > x1) x1 = px;
        if (py < y0) y0 = py; if (py > y1) y1 = py;
        sumX += px; sumY += py; sumXX += px * px; sumYY += py * py; sumXY += px * py;
        if (px > 0 && mask[p - 1] && !seen[p - 1]) { seen[p - 1] = 1; stack[sp++] = p - 1; }
        if (px < w - 1 && mask[p + 1] && !seen[p + 1]) { seen[p + 1] = 1; stack[sp++] = p + 1; }
        if (py > 0 && mask[p - w] && !seen[p - w]) { seen[p - w] = 1; stack[sp++] = p - w; }
        if (py < h - 1 && mask[p + w] && !seen[p + w]) { seen[p + w] = 1; stack[sp++] = p + w; }
      }
      if (area < minArea) continue;
      var bw = x1 - x0 + 1, bh = y1 - y0 + 1;
      var mx = sumX / area, my = sumY / area;
      var vx = sumXX / area - mx * mx, vy = sumYY / area - my * my;
      var cxy = sumXY / area - mx * my;
      var angle = 0.5 * Math.atan2(2 * cxy, (vx - vy) || 1e-6);
      comps.push({
        area: area, x0: x0, y0: y0, x1: x1, y1: y1, w: bw, h: bh,
        cx: mx, cy: my, angle: angle * 180 / Math.PI,
        fill: area / (bw * bh)
      });
    }
    return comps;
  }

  function iou(a, b) {
    var ax2 = a.x0 + a.w, ay2 = a.y0 + a.h, bx2 = b.x0 + b.w, by2 = b.y0 + b.h;
    var ix = Math.max(0, Math.min(ax2, bx2) - Math.max(a.x0, b.x0));
    var iy = Math.max(0, Math.min(ay2, by2) - Math.max(a.y0, b.y0));
    var inter = ix * iy;
    var uni = a.w * a.h + b.w * b.h - inter;
    return uni > 0 ? inter / uni : 0;
  }

  function nms(list, thr) {
    list.sort(function (a, b) { return b.score - a.score; });
    var out = [];
    for (var i = 0; i < list.length; i++) {
      var keep = true;
      for (var j = 0; j < out.length; j++) {
        if (iou(list[i], out[j]) > thr) { keep = false; break; }
      }
      if (keep) out.push(list[i]);
    }
    return out;
  }

  /* ---------------------------------------------------------- HSV 掩膜 */
  function colorMask(img, w, h, kind, satMin, valMin) {
    var d = img.data, out = new Uint8Array(w * h);
    var hLo = 0, hHi = 0, wrap = false;
    if (kind === 'blue') { hLo = 190; hHi = 255; }
    else if (kind === 'yellow') { hLo = 16; hHi = 55; }
    else if (kind === 'green') { hLo = 80; hHi = 175; }
    else if (kind === 'white') { hLo = 0; hHi = 360; wrap = true; }

    for (var i = 0, p = 0; i < out.length; i++, p += 4) {
      var r = d[p], g = d[p + 1], b = d[p + 2];
      var mx = r > g ? (r > b ? r : b) : (g > b ? g : b);
      var mn = r < g ? (r < b ? r : b) : (g < b ? g : b);
      var v = mx / 255;
      if (v < valMin) continue;
      var delta = mx - mn;
      var s = mx === 0 ? 0 : delta / mx;
      if (kind === 'white') {
        /* 白牌（警/军/使）没有色相，只能靠「很亮 + 很淡 + 局部有明显边框」，
           命中率低，所以权重也低，仅作为兜底 */
        if (s < 0.14 && v > 0.62) out[i] = 1;
        continue;
      }
      if (s < satMin) continue;
      var hh;
      if (delta === 0) hh = 0;
      else if (mx === r) hh = 60 * (((g - b) / delta) % 6);
      else if (mx === g) hh = 60 * ((b - r) / delta + 2);
      else hh = 60 * ((r - g) / delta + 4);
      if (hh < 0) hh += 360;
      if (hh >= hLo && hh <= hHi) out[i] = 1;
    }
    return out;
  }

  /* ---------------------------------------------------------- 检测 */
  function detect(img, w, h, sc) {
    var t0 = now();
    var minArea = Math.max(320, w * h * 0.00035);
    var cands = [];
    var diag = { masks: {}, tried: [] };

    var kinds = sc.colors.slice();
    var params = {
      blue: [0.34, 0.16],
      yellow: [0.36, 0.30],
      green: [0.20, 0.18],
      white: [0.10, 0.55]
    };

    kinds.forEach(function (kind) {
      var p = params[kind] || [0.3, 0.2];
      var m = colorMask(img, w, h, kind, p[0], p[1]);
      diag.masks[kind] = m;
      var mc = close(m, w, h, kind === 'green' ? 2 : 2);
      diag.tried.push(kind);
      var comps = label(mc, w, h, minArea);
      comps.forEach(function (c) {
        var ar = c.w / c.h;
        /* 下限不能卡太死：车牌倾斜 30° 时，轴对齐外接框的宽高比会从 3.0
           掉到 1.3 左右，卡 1.55 就等于把「旋转工况」整类丢掉。
           这里放到 1.30，靠后面的箭头判断和倾角惩罚去兜。 */
        if (ar < 1.30 || ar > 6.8) return;
        if (c.h < 13 || c.w < 30) return;
        if (c.fill < 0.30) return;
        /* 车牌内部有大量字符，颜色纯度不会特别高，但也不会是纯色块；
           给一个宽区间，主要靠长宽比和尺寸排序 */
        if (c.fill > 0.985 && kind !== 'white') return;
        var aspect = Math.exp(-Math.pow(Math.log(ar / 3.05), 2) / 0.22);
        var sizeScore = clamp(c.h / 70, 0.15, 1);
        var fillScore = clamp(1 - Math.abs(c.fill - 0.72) * 1.8, 0, 1);
        var score = 0.52 * aspect + 0.26 * sizeScore + 0.22 * fillScore;
        if (kind === 'white') score *= 0.86;
        cands.push({
          x0: c.x0, y0: c.y0, w: c.w, h: c.h, cx: c.cx, cy: c.cy,
          angle: c.angle, score: score, source: 'color-' + kind, kind: kind
        });
      });
    });

    /* 边缘兜底：颜色先验在褪色、夜间、灰阶图上会失效，用「一排竖边」
       的特征再捞一次。代价是慢，所以只在必要时跑。 */
    var best = cands.sort(function (a, b) { return b.score - a.score; })[0];
    if (!best || best.score < 0.66) {
      var g = toGray(img, w, h);
      var edge = new Uint8Array(w * h);
      var sum = 0, sum2 = 0, n = 0;
      for (var y = 1; y < h - 1; y++) {
        for (var x = 1; x < w - 1; x++) {
          var i = y * w + x;
          var gx = Math.abs(g[i + 1] - g[i - 1]);
          var gy = Math.abs(g[i + w] - g[i - w]);
          var m = gx * 0.8 + gy * 0.2;
          edge[i] = m > 26 ? 1 : 0;
          sum += m; sum2 += m * m; n++;
        }
      }
      var mean = sum / n, sd = Math.sqrt(Math.max(0, sum2 / n - mean * mean));
      for (var k = 0; k < w * h; k++) if (edge[k]) edge[k] = 1;
      diag.edgeMean = Math.round(mean); diag.edgeSd = Math.round(sd);
      var ec = closeH(edge, w, h, 7);
      var comps2 = label(ec, w, h, minArea);
      comps2.forEach(function (c) {
        var ar = c.w / c.h;
        if (ar < 1.7 || ar > 6.5) return;
        if (c.h < 13 || c.w < 34) return;
        if (c.fill < 0.16) return;
        var aspect = Math.exp(-Math.pow(Math.log(ar / 3.05), 2) / 0.26);
        var score = 0.30 * aspect + 0.12 * clamp(c.h / 70, 0.1, 1);
        cands.push({
          x0: c.x0, y0: c.y0, w: c.w, h: c.h, cx: c.cx, cy: c.cy,
          angle: c.angle, score: score, source: 'edge', kind: 'edge'
        });
      });
    }

    /* 场景里的 angle_tolerance 不是摆设：倾角超出容忍度就按超出量扣分，
       宁可让决策层拒识，也不要拿一张歪到看不清的图去硬认。 */
    var tol = sc.angle_tolerance || 30;
    cands.forEach(function (c) {
      var over = Math.abs(c.angle || 0) - tol;
      if (over > 0) c.score *= Math.max(0.30, 1 - over / 40);
    });
    var picked = nms(cands, 0.35)
      .sort(function (a, b) { return b.score - a.score; })
      .slice(0, Math.max(2, sc.max_plates + 1));
    return { cands: picked, ms: now() - t0, diag: diag };
  }

  /* ---------------------------------------------------------- 旋转裁切 */
  function warp(img, w, h, cand, outW) {
    var ang = clamp(cand.angle || 0, -60, 60);
    var rad = ang * Math.PI / 180;
    var c = Math.cos(rad), s = Math.sin(rad);
    /* 把候选框按角度扩一点，防止字符被切掉 */
    var hw = cand.w / 2 * 1.055, hh = cand.h / 2 * 1.10;
    var oW = Math.round(outW), oH = Math.round(outW / 3.1);
    var cv = makeCanvas(oW, oH);
    var ctx = cv.getContext('2d');
    var out = ctx.createImageData(oW, oH);
    var od = out.data, sd = img.data;

    for (var v = 0; v < oH; v++) {
      var fy = (v / (oH - 1) * 2 - 1) * hh;
      for (var u = 0; u < oW; u++) {
        var fx = (u / (oW - 1) * 2 - 1) * hw;
        var sx = cand.cx + fx * c - fy * s;
        var sy = cand.cy + fx * s + fy * c;
        var X = clamp(sx, 0, w - 1.001), Y = clamp(sy, 0, h - 1.001);
        var x0 = X | 0, y0 = Y | 0;
        var dx = X - x0, dy = Y - y0;
        var p00 = (y0 * w + x0) * 4, p10 = p00 + 4;
        var p01 = p00 + w * 4, p11 = p01 + 4;
        var o = (v * oW + u) * 4;
        for (var ch = 0; ch < 3; ch++) {
          var top = sd[p00 + ch] * (1 - dx) + sd[p10 + ch] * dx;
          var bot = sd[p01 + ch] * (1 - dx) + sd[p11 + ch] * dx;
          od[o + ch] = top * (1 - dy) + bot * dy;
        }
        od[o + 3] = 255;
      }
    }
    ctx.putImageData(out, 0, 0);

    /* 上面为了不切字，把候选框外扩了 5.5% / 10%。外扩进来的那一圈其实是
       车牌外侧的保险杠和竖边，二值化后就是一条贴着边的白柱，会和首/末
       字符粘成一块，把字压扁。这里把外扩量的 8 成收回去，只留一点余量。 */
    var mx = Math.round(oW * 0.021), my = Math.round(oH * 0.033);
    var cw2 = oW - 2 * mx, ch2 = oH - 2 * my;
    if (mx > 0 && cw2 > 40 && ch2 > 16) {
      var cv2 = makeCanvas(cw2, ch2);
      var c2 = cv2.getContext('2d');
      c2.drawImage(cv, mx, my, cw2, ch2, 0, 0, cw2, ch2);
      return { canvas: cv2, width: cw2, height: ch2, angle: ang };
    }
    return { canvas: cv, width: oW, height: oH, angle: ang };
  }

  /* ---------------------------------------------------------- 底色纯度 */

  /* 车牌是「纯色底 + 高对比字符」：矫正后的灰度直方图强烈双峰。
     车身、格栅、轮毂这些干扰区是连续灰度，双峰性差。
     用 Otsu 的类间方差占总方差的比例来衡量，取值 0..1。 */
  function bimodality(gray) {
    var hist = new Float64Array(256), total = 0, i;
    for (i = 0; i < gray.length; i++) { hist[gray[i]]++; total++; }
    if (!total) return 0;
    var sum = 0;
    for (i = 0; i < 256; i++) sum += i * hist[i];
    var mu = sum / total, variance = 0;
    for (i = 0; i < 256; i++) variance += hist[i] * (i - mu) * (i - mu);
    variance /= total;
    if (variance < 1e-6) return 0;

    var sumB = 0, wB = 0, best = 0;
    for (var th = 0; th < 256; th++) {
      wB += hist[th];
      if (wB <= 0) continue;
      var wF = total - wB;
      if (wF <= 0) break;
      sumB += th * hist[th];
      var mB = sumB / wB, mF = (sum - sumB) / wF;
      var between = wB * wF * (mB - mF) * (mB - mF);
      if (between > best) best = between;
    }
    return clamp(best / (total * total * variance), 0, 1);
  }

  /* ---------------------------------------------------------- 质量评估 */
  function laplacianVar(gray, w, h) {
    var sum = 0, sum2 = 0, n = 0;
    for (var y = 1; y < h - 1; y++) {
      for (var x = 1; x < w - 1; x++) {
        var i = y * w + x;
        var v = 4 * gray[i] - gray[i - 1] - gray[i + 1] - gray[i - w] - gray[i + w];
        sum += v; sum2 += v * v; n++;
      }
    }
    var m = sum / n;
    return Math.max(0, sum2 / n - m * m);
  }

  function assess(gray, w, h, angle) {
    /* 统一把车牌缩到 64px 高再量清晰度，否则同一块牌裁大裁小方差差两个数量级 */
    var scale = 64 / h;
    var sw = Math.max(32, Math.round(w * scale)), sh = 64;
    var small = new Float32Array(sw * sh);
    for (var y = 0; y < sh; y++) {
      var sy = Math.min(h - 1, Math.round(y / scale));
      for (var x = 0; x < sw; x++) {
        var sx = Math.min(w - 1, Math.round(x / scale));
        small[y * sw + x] = gray[sy * w + sx];
      }
    }
    var lap = laplacianVar(small, sw, sh);
    var mean = 0;
    for (var i = 0; i < small.length; i++) mean += small[i];
    mean /= small.length;

    var sharpness = clamp(Math.log10(lap + 1) / 2.05, 0, 1);
    var brightness = 1 - Math.min(1, Math.abs(mean - 132) / 132);
    var plaus = clamp(h / 60, 0, 1);
    var tilt = 1 - clamp(Math.abs(angle) / 28, 0, 1);

    var score = 0.40 * sharpness + 0.24 * brightness + 0.20 * plaus + 0.16 * tilt;
    var issues = [];
    if (sharpness < 0.42) issues.push('清晰度偏低（拉普拉斯方差 ' + lap.toFixed(0) + '），考虑重拍或触发增强');
    if (brightness < 0.4) issues.push('曝光偏离（均值 ' + mean.toFixed(0) + '），' + (mean < 132 ? '欠曝' : '过曝'));
    if (h < 26) issues.push('车牌像素高仅 ' + h + 'px，字符笔画不足 2px');
    if (Math.abs(angle) > 12) issues.push('倾斜 ' + angle.toFixed(1) + '°，已按主方向矫正');
    if (!issues.length) issues.push('画质良好，无需特殊处理');

    var grade = score >= 0.70 ? 'A' : score >= 0.48 ? 'B' : 'C';
    return {
      score: score,
      grade: grade,
      grade_name: grade === 'A' ? '清晰档' : grade === 'B' ? '一般档' : '恶劣档',
      tilt_deg: Math.abs(angle),
      plate_height: Math.round(h),
      issues: issues,
      breakdown: { sharpness: sharpness, brightness: brightness, plausibility: plaus, tilt: tilt },
      raw: { laplacian_var: Math.round(lap), mean_luma: Math.round(mean) }
    };
  }

  /* ---------------------------------------------------------- 二值化 */
  function otsu(gray) {
    var hist = new Array(256);
    for (var i = 0; i < 256; i++) hist[i] = 0;
    for (var k = 0; k < gray.length; k++) hist[clamp(gray[k] | 0, 0, 255)]++;
    var total = gray.length, sum = 0;
    for (var t = 0; t < 256; t++) sum += t * hist[t];
    var sumB = 0, wB = 0, best = 0, thr = 128;
    for (var t2 = 0; t2 < 256; t2++) {
      wB += hist[t2];
      if (!wB) continue;
      var wF = total - wB;
      if (!wF) break;
      sumB += t2 * hist[t2];
      var mB = sumB / wB, mF = (sum - sumB) / wF;
      var between = wB * wF * (mB - mF) * (mB - mF);
      if (between > best) { best = between; thr = t2; }
    }
    return thr;
  }

  /* 局部均值二值化：应对车牌一侧被阴影压暗的情况 */
  function adaptiveBin(gray, w, h, ratio) {
    var out = new Uint8Array(w * h);
    var r = Math.max(4, Math.round(h / 6));
    for (var y = 0; y < h; y++) {
      for (var x = 0; x < w; x++) {
        var s = 0, n = 0;
        var y0 = Math.max(0, y - r), y1 = Math.min(h - 1, y + r);
        var x0 = Math.max(0, x - r), x1 = Math.min(w - 1, x + r);
        for (var yy = y0; yy <= y1; yy += 2) {
          for (var xx = x0; xx <= x1; xx += 2) { s += gray[yy * w + xx]; n++; }
        }
        var mean = s / n;
        out[y * w + x] = gray[y * w + x] > mean * ratio ? 1 : 0;
      }
    }
    return out;
  }

  /* ---------------------------------------------------------- 切分 */

  /* 带标签图的连通域：比 label() 多返回 id 图，方便按连通域做清洗 */
  function labelIds(mask, w, h) {
    var ids = new Int32Array(w * h).fill(-1);
    var comps = [];
    var stack = new Int32Array(w * h);
    var next = 0;
    for (var i = 0; i < w * h; i++) {
      if (!mask[i] || ids[i] !== -1) continue;
      var id = next++;
      var sp = 0;
      stack[sp++] = i;
      ids[i] = id;
      var area = 0, x0 = w, y0 = h, x1 = 0, y1 = 0;
      while (sp > 0) {
        var p = stack[--sp];
        var px = p % w, py = (p / w) | 0;
        area++;
        if (px < x0) x0 = px; if (px > x1) x1 = px;
        if (py < y0) y0 = py; if (py > y1) y1 = py;
        if (px > 0 && mask[p - 1] && ids[p - 1] === -1) { ids[p - 1] = id; stack[sp++] = p - 1; }
        if (px < w - 1 && mask[p + 1] && ids[p + 1] === -1) { ids[p + 1] = id; stack[sp++] = p + 1; }
        if (py > 0 && mask[p - w] && ids[p - w] === -1) { ids[p - w] = id; stack[sp++] = p - w; }
        if (py < h - 1 && mask[p + w] && ids[p + w] === -1) { ids[p + w] = id; stack[sp++] = p + w; }
      }
      comps.push({ id: id, area: area, x0: x0, y0: y0, x1: x1, y1: y1, w: x1 - x0 + 1, h: y1 - y0 + 1 });
    }
    return { ids: ids, comps: comps };
  }

  /* 清洗墨迹：车牌边框、外部背景、噪点都会被干掉，只留字符块。
     不做这一步，白牌/蓝牌的外框会变成一条贯穿全宽的连通域，
     垂直投影永远降不下去，切分必然失败。 */
  function cleanInk(bin, w, h) {
    var lab = labelIds(bin, w, h);
    var keep = new Uint8Array(lab.comps.length);
    var maxArea = w * h * 0.42;
    var minArea = Math.max(8, w * h * 0.0012);
    lab.comps.forEach(function (c) {
      var touchTop = c.y0 <= 1, touchBottom = c.y1 >= h - 2;
      var touchLeft = c.x0 <= 1, touchRight = c.x1 >= w - 2;
      /* 横贯整幅的边框：又长又扁 */
      if (c.w > w * 0.62 && c.h < h * 0.30) return;
      if (c.h > h * 0.94 && c.w > w * 0.5) return;
      if (c.area > maxArea) return;
      if (c.area < minArea) return;
      if (c.h < h * 0.22) return;                 // 高度不到车牌 22% 的，多半是边框/铆钉
      if ((touchTop && touchBottom) && c.w > w * 0.4) return;
      if ((touchLeft || touchRight) && c.w < w * 0.05 && c.h > h * 0.7) return;
      keep[c.id] = 1;
    });
    var out = new Uint8Array(w * h);
    var any = 0;
    for (var i = 0; i < w * h; i++) {
      var id = lab.ids[i];
      if (id >= 0 && keep[id]) { out[i] = 1; any++; }
    }
    if (any < w * h * 0.01) return null;   // 洗没了，说明假设本身不对
    return out;
  }

  /* ---------------------------------------------------------- 切分

     车牌版式先验：普通牌 7 位、新能源 8 位，字符宽高比约 1:2。
     流程是「投影找连续墨迹段 → 按真实墨迹高度滤掉间隔符/边框 →
     把段数修正到目标位数（多了就合最窄的缝，少了就劈最宽的一段）」。
     版式是硬约束，比死调投影阈值稳得多。 */
  function segment(bin, w, h, nTarget) {
    var proj = new Float32Array(w);
    for (var x = 0; x < w; x++) {
      var c = 0;
      for (var y = 0; y < h; y++) if (bin[y * w + x]) c++;
      proj[x] = c;
    }
    /* 1-2-1 平滑：去掉单列噪点，又不抹平窄缝 */
    var sm = new Float32Array(w);
    for (var i = 0; i < w; i++) {
      var a = proj[Math.max(0, i - 1)], b = proj[i], d = proj[Math.min(w - 1, i + 1)];
      sm[i] = (a + 2 * b + d) / 4;
    }
    var mx = 0;
    for (var m = 0; m < w; m++) if (sm[m] > mx) mx = sm[m];
    if (mx <= 0) return [];

    var thr = Math.max(1.5, mx * 0.10, h * 0.025);
    var runs = [], inRun = false, st = 0;
    for (var k = 0; k < w; k++) {
      if (sm[k] > thr) { if (!inRun) { inRun = true; st = k; } }
      else if (inRun) { inRun = false; runs.push([st, k - 1]); }
    }
    if (inRun) runs.push([st, w - 1]);
    if (!runs.length) return [];

    /* 每段的真实墨迹高度：间隔符「·」靠这个被剔掉（投影高度看不出来） */
    function vspan(r) {
      var top = h, bot = -1;
      for (var x2 = r[0]; x2 <= r[1]; x2++) {
        for (var y2 = 0; y2 < h; y2++) {
          if (bin[y2 * w + x2]) { if (y2 < top) top = y2; if (y2 > bot) bot = y2; }
        }
      }
      return bot < 0 ? 0 : bot - top + 1;
    }
    runs.forEach(function (r) { r.v = vspan(r); r.wd = r[1] - r[0] + 1; });

    var sortedV = runs.map(function (r) { return r.v; }).sort(function (p, q) { return p - q; });
    var medV = sortedV[Math.floor(sortedV.length / 2)] || h;
    /* 高度不到中位数 62% 的：间隔符、铆钉、车牌边角的小字 */
    runs = runs.filter(function (r) {
      return r.v >= medV * 0.62 && r.wd >= Math.max(2, medV * 0.09);
    });
    if (!runs.length) return [];

    /* 同一个字符被断成两块的（'0' 上下断开、汉字偏旁分离）：极小缝先粘回去 */
    var glued = [runs[0]];
    for (var q = 1; q < runs.length; q++) {
      var prev = glued[glued.length - 1];
      if (runs[q][0] - prev[1] - 1 <= Math.max(1, medV * 0.05)) prev[1] = runs[q][1];
      else glued.push(runs[q]);
    }
    runs = glued;

    /* 字宽约 0.52 倍字高，两字粘连约 1.05 倍——用这个判断够不够合/劈 */
    var cw = medV * 0.52;
    var n = nTarget || 7;
    var guard = 0;

    while (runs.length > n && guard++ < 20) {
      var bi = -1, bg = Infinity;
      for (var q2 = 1; q2 < runs.length; q2++) {
        var gap = runs[q2][0] - runs[q2 - 1][1] - 1;
        var wid = runs[q2][1] - runs[q2 - 1][0] + 1;
        if (wid > cw * 1.42) continue;   /* 合起来超过两个字宽，说明是两个真字符，不许合 */
        if (gap < bg) { bg = gap; bi = q2; }
      }
      if (bi < 0) break;
      runs[bi - 1][1] = runs[bi][1];
      runs.splice(bi, 1);
    }

    while (runs.length < n && guard++ < 40) {
      var wi = -1, ww2 = -1;
      for (var q3 = 0; q3 < runs.length; q3++) {
        var wd2 = runs[q3][1] - runs[q3][0];
        if (wd2 > ww2) { ww2 = wd2; wi = q3; }
      }
      var r0 = runs[wi][0], r1 = runs[wi][1];
      if (r1 - r0 < cw * 1.30) break;   /* 不到两个字宽，硬劈只会把字劈碎 */
      var mid = (r0 + r1) / 2, half = (r1 - r0) * 0.30;
      var cut = Math.round(mid), cv = Infinity;
      var lo = Math.max(r0 + 2, Math.round(mid - half));
      var hi = Math.min(r1 - 1, Math.round(mid + half));
      for (var t = lo; t <= hi; t++) {
        var v = sm[t - 1] + sm[t];
        if (v < cv) { cv = v; cut = t; }
      }
      runs.splice(wi, 1, [r0, cut - 1], [cut, r1]);
    }

    return runs.slice(0, 9);
  }
  /* 从整条竖带里只取出「这个字符」的像素：按连通域面积筛掉间隔符「·」、
     车牌边框和反光噪点，再让 charFeature 按剩余墨迹的紧包围盒归一化。
     少了这一步，汉字那条带里会混进左边框，字被横向拉扁，怎么匹配都错。 */
  function charBlock(bin, w, h, x0, x1) {
    var cw = x1 - x0 + 1;
    var sub = new Uint8Array(cw * h);
    for (var y = 0; y < h; y++) {
      for (var x = 0; x < cw; x++) sub[y * cw + x] = bin[y * w + (x0 + x)];
    }
    var lab = labelIds(sub, cw, h);
    if (!lab.comps.length) return sub;
    var maxA = 0, maxH = 0;
    lab.comps.forEach(function (c) { if (c.area > maxA) maxA = c.area; if (c.h > maxH) maxH = c.h; });
    var keep = new Uint8Array(lab.comps.length);
    lab.comps.forEach(function (c) {
      if (c.area < maxA * 0.18 || c.h < maxH * 0.38) return;
      /* 又薄又高、还贴着边的：车牌边框，不是笔画 */
      if (c.w < cw * 0.17 && c.h > h * 0.78) return;
      keep[c.id] = 1;
    });
    var out = new Uint8Array(cw * h), any = 0;
    for (var i = 0; i < cw * h; i++) {
      var id = lab.ids[i];
      if (id >= 0 && keep[id]) { out[i] = 1; any++; }
    }
    return any ? out : sub;
  }

  /* 裁掉文字带以外的行：车牌上下边框、保险杠边缘会横向拉出一条
     又长又薄的墨迹，和首/末字符粘在一起，把字压扁。判断依据是行墨迹
     计数——字符所在的行计数高，边框行只有薄薄一条。 */
  function trimRows(bin, w, h) {
    var cnt = new Array(h);
    var mx = 0;
    for (var y = 0; y < h; y++) {
      var c = 0;
      for (var x = 0; x < w; x++) if (bin[y * w + x]) c++;
      cnt[y] = c;
      if (c > mx) mx = c;
    }
    if (mx <= 0) return bin;
    var thr = mx * 0.30;
    /* 找最长的一段连续「高墨迹」行 */
    var bestA = -1, bestB = -1, a = -1;
    for (var i = 0; i <= h; i++) {
      var on = i < h && cnt[i] >= thr;
      if (on && a < 0) a = i;
      else if (!on && a >= 0) {
        if (i - 1 - a > bestB - bestA) { bestA = a; bestB = i - 1; }
        a = -1;
      }
    }
    if (bestA < 0) return bin;
    var pad = Math.max(2, Math.round(h * 0.03));
    var top = Math.max(0, bestA - pad), bot = Math.min(h - 1, bestB + pad);
    if (top === 0 && bot === h - 1) return bin;
    var out = new Uint8Array(w * h);
    for (var y2 = top; y2 <= bot; y2++) {
      for (var x2 = 0; x2 < w; x2++) out[y2 * w + x2] = bin[y2 * w + x2];
    }
    return out;
  }

  /* 与 trimRows 对应：切掉左右两侧的竖边框（车牌白边）。
     只在外侧 7% 宽度内动手，避免把首字母/汉字的竖笔画当边框削掉。 */
  function trimCols(bin, w, h) {
    var cnt = new Array(w);
    var mx = 0;
    for (var x = 0; x < w; x++) {
      var c = 0;
      for (var y = 0; y < h; y++) if (bin[y * w + x]) c++;
      cnt[x] = c;
      if (c > mx) mx = c;
    }
    if (mx <= 0) return bin;
    var bandH = 0;
    for (var y2 = 0; y2 < h; y2++) {
      for (var x2 = 0; x2 < w; x2++) if (bin[y2 * w + x2]) { bandH++; break; }
    }
    var thr = Math.max(mx * 0.55, bandH * 0.68);
    var lim = Math.max(3, Math.round(w * 0.07));
    var out = bin, changed = false;
    var xl = 0;
    while (xl < lim && cnt[xl] >= thr) xl++;
    var xr = w - 1;
    while (xr > w - 1 - lim && cnt[xr] >= thr) xr--;
    if (xl === 0 && xr === w - 1) return bin;
    out = new Uint8Array(bin.length);
    out.set(bin);
    for (var x3 = 0; x3 < xl; x3++) for (var y3 = 0; y3 < h; y3++) out[y3 * w + x3] = 0;
    for (var x4 = xr + 1; x4 < w; x4++) for (var y4 = 0; y4 < h; y4++) out[y4 * w + x4] = 0;
    return out;
  }

  function charScoreOf(segs, h) {
    if (!segs.length) return -1;
    var n = segs.length;
    var ideal = (n === 7 || n === 8) ? 1 : (n === 6 || n === 9) ? 0.62 : 0.24;
    var hs = segs.map(function (r) { return r[1] - r[0] + 1; });
    var meanW = hs.reduce(function (a, b) { return a + b; }, 0) / n;
    var variance = hs.reduce(function (a, b) { return a + Math.pow(b - meanW, 2); }, 0) / n;
    var regular = 1 - clamp(Math.sqrt(variance) / (meanW + 1e-6), 0, 1);
    return 0.68 * ideal + 0.32 * regular;
  }

  /* ---------------------------------------------------------- 模板库 */
  var TEMPLATE = { grid: null, map: {}, prov: {} };

  function inkBox(bin, w, h) {
    var x0 = w, y0 = h, x1 = 0, y1 = 0, any = false;
    for (var y = 0; y < h; y++) {
      for (var x = 0; x < w; x++) {
        if (bin[y * w + x]) {
          any = true;
          if (x < x0) x0 = x; if (x > x1) x1 = x;
          if (y < y0) y0 = y; if (y > y1) y1 = y;
        }
      }
    }
    if (!any) return null;
    return { x0: x0, y0: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
  }

  /* 把任意尺寸的字形采样成 16×32 的特征网格（灰度 0..1） */
  function gridFeature(getter, bw, bh, gw, gh) {
    var f = new Float32Array(gw * gh);
    for (var y = 0; y < gh; y++) {
      for (var x = 0; x < gw; x++) {
        /* 每个格子取平均，等价于面积重采样 */
        var x0 = Math.floor(x * bw / gw), x1 = Math.max(x0 + 1, Math.floor((x + 1) * bw / gw));
        var y0 = Math.floor(y * bh / gh), y1 = Math.max(y0 + 1, Math.floor((y + 1) * bh / gh));
        var s = 0, n = 0;
        for (var yy = y0; yy < y1 && yy < bh; yy++) {
          for (var xx = x0; xx < x1 && xx < bw; xx++) { s += getter(xx, yy); n++; }
        }
        f[y * gw + x] = n ? s / n : 0;
      }
    }
    /* 不做 3×3 均值模糊：面积重采样本身已带抗锯齿，再模糊一轮会把
       「8 / 0 / B / 6」这类字的内孔抹平，区分度反而更差。 */
    return f;
  }

  function profiles(f, gw, gh) {
    var row = new Float32Array(gh), col = new Float32Array(gw);
    for (var y = 0; y < gh; y++) {
      for (var x = 0; x < gw; x++) {
        row[y] += f[y * gw + x] / gw;
        col[x] += f[y * gw + x] / gh;
      }
    }
    return { row: row, col: col };
  }

  /* Pearson 相关（必须去均值）。
     二值图的格子密度全为正数，用余弦相似度时任意两个字都会落在
     0.7~0.95，等于没有区分力——这是模板匹配最容易踩的坑。 */
  function corr(a, b) {
    var n = a.length, i;
    if (!n || n !== b.length) return 0;
    var ma = 0, mb = 0;
    for (i = 0; i < n; i++) { ma += a[i]; mb += b[i]; }
    ma /= n; mb /= n;
    var sa = 0, sb = 0, sab = 0;
    for (i = 0; i < n; i++) {
      var da = a[i] - ma, db = b[i] - mb;
      sa += da * da; sb += db * db; sab += da * db;
    }
    if (sa < 1e-9 || sb < 1e-9) return 0;
    return sab / Math.sqrt(sa * sb);
  }

  /* 分辨率：细网格看笔画结构，粗网格抗噪，两路都用 */
  var GW = 18, GH = 36, CW = 7, CH = 14;
  var PGW = 20, PGH = 40;

  function buildTemplates() {
    if (TEMPLATE.grid) return TEMPLATE;
    var chars = (POS0 + POSLAST).split('').filter(function (c, i, arr) { return arr.indexOf(c) === i; });
    var cv = makeCanvas(96, 96);
    var ctx = cv.getContext('2d');
    var fonts = [
      'bold 64px "SimHei","Microsoft YaHei","PingFang SC","Heiti SC",sans-serif',
      '64px "Microsoft YaHei","PingFang SC","Noto Sans CJK SC",sans-serif'
    ];

    chars.forEach(function (ch) {
      var list = [];
      fonts.forEach(function (font) {
        ctx.clearRect(0, 0, 96, 96);
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, 96, 96);
        ctx.fillStyle = '#000';
        ctx.font = font;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(ch, 48, 50);
        var img = ctx.getImageData(0, 0, 96, 96);
        var bin = new Uint8Array(96 * 96);
        for (var i = 0, p = 0; i < bin.length; i++, p += 4) {
          bin[i] = img.data[p] < 120 ? 1 : 0;
        }
        var box = inkBox(bin, 96, 96);
        if (!box || box.w < 3 || box.h < 6) return;
        /* 每个字体各留一份，匹配时取最高分：实拍车牌的字形介于
           黑体和雅黑之间，单模板会一路错到底 */
        list.push(buildFeature(function (x, y) {
          return bin[(box.y0 + y) * 96 + (box.x0 + x)];
        }, box.w, box.h));
      });
      if (list.length) TEMPLATE.map[ch] = list;
    });
    /* 省份汉字另渲一份高分辨率灰度模板：二值化会把「皖 / 赣 / 豫」这类
       密笔画字的内部缝隙糊成一团，灰度图保留的过渡信息多得多。 */
    var cvP = makeCanvas(160, 160);
    var ctxP = cvP.getContext('2d');
    POS0.split('').forEach(function (ch) {
      var list = [];
      fonts.forEach(function (font) {
        var fp = font.replace('64px', '132px');
        ctxP.fillStyle = '#000';
        ctxP.fillRect(0, 0, 160, 160);
        ctxP.fillStyle = '#fff';
        ctxP.font = fp;
        ctxP.textAlign = 'center';
        ctxP.textBaseline = 'middle';
        ctxP.fillText(ch, 80, 82);
        var img = ctxP.getImageData(0, 0, 160, 160);
        var x0 = 160, y0 = 160, x1 = -1, y1 = -1;
        for (var y = 0; y < 160; y++) {
          for (var x = 0; x < 160; x++) {
            if (img.data[(y * 160 + x) * 4] > 30) {
              if (x < x0) x0 = x; if (x > x1) x1 = x;
              if (y < y0) y0 = y; if (y > y1) y1 = y;
            }
          }
        }
        if (x1 < 0) return;
        var bw = x1 - x0 + 1, bh = y1 - y0 + 1;
        list.push({
          grid: gridFeature(function (x, y) {
            return img.data[((y0 + y) * 160 + (x0 + x)) * 4] / 255;
          }, bw, bh, PGW, PGH),
          ar: bw / bh
        });
      });
      if (list.length) TEMPLATE.prov[ch] = list;
    });

    TEMPLATE.grid = true;
    return TEMPLATE;
  }

  /* 省份字的灰度特征：紧包围盒 + 按「字内 / 字外」均值做归一化，
     这样蓝牌白字、白牌黑字都能落到同一个 0..1 极性上。 */
  function provinceFeature(gray, w, sub, cw, bh, x0) {
    var bx0 = cw, bx1 = -1, by0 = bh, by1 = -1;
    for (var y = 0; y < bh; y++) {
      for (var x = 0; x < cw; x++) {
        if (sub[y * cw + x]) {
          if (x < bx0) bx0 = x; if (x > bx1) bx1 = x;
          if (y < by0) by0 = y; if (y > by1) by1 = y;
        }
      }
    }
    if (bx1 < 0) return null;
    var bw = bx1 - bx0 + 1, bh2 = by1 - by0 + 1;

    var inS = 0, inN = 0, outS = 0, outN = 0;
    for (var yy = by0; yy <= by1; yy++) {
      for (var xx = bx0; xx <= bx1; xx++) {
        var g0 = gray[yy * w + x0 + xx];
        if (sub[yy * cw + xx]) { inS += g0; inN++; } else { outS += g0; outN++; }
      }
    }
    var fgv = inN ? inS / inN : 255, bgv = outN ? outS / outN : 0;
    var lightInk = fgv >= bgv;
    var lo = Math.min(fgv, bgv), hi = Math.max(fgv, bgv);
    var span = Math.max(16, hi - lo);

    var f = new Float32Array(PGW * PGH);
    for (var gy = 0; gy < PGH; gy++) {
      var sy0 = by0 + Math.floor(gy * bh2 / PGH);
      var sy1 = by0 + Math.max(Math.floor(gy * bh2 / PGH) + 1, Math.floor((gy + 1) * bh2 / PGH));
      for (var gx = 0; gx < PGW; gx++) {
        var sx0 = bx0 + Math.floor(gx * bw / PGW);
        var sx1 = bx0 + Math.max(Math.floor(gx * bw / PGW) + 1, Math.floor((gx + 1) * bw / PGW));
        var s2 = 0, n2 = 0;
        for (var y2 = sy0; y2 < sy1 && y2 <= by1; y2++) {
          for (var x2 = sx0; x2 < sx1 && x2 <= bx1; x2++) { s2 += gray[y2 * w + x0 + x2]; n2++; }
        }
        var v = n2 ? s2 / n2 : bgv;
        v = (v - lo) / span;
        f[gy * PGW + gx] = clamp(lightInk ? v : 1 - v, -0.25, 1.25);
      }
    }
    return { grid: f, ar: bw / bh2 };
  }

  function matchProvince(feat, allowed) {
    var best = null, second = null;
    for (var i = 0; i < allowed.length; i++) {
      var vs = TEMPLATE.prov[allowed[i]];
      if (!vs) continue;
      var sim = -2;
      for (var v = 0; v < vs.length; v++) {
        var t = vs[v];
        var sc2 = corr(feat.grid, t.grid)
          - Math.min(0.22, Math.abs(Math.log((feat.ar + 1e-3) / (t.ar + 1e-3))) * 0.10);
        if (sc2 > sim) sim = sc2;
      }
      if (!best || sim > best.sim) { second = best; best = { ch: allowed[i], sim: sim }; }
      else if (!second || sim > second.sim) { second = { ch: allowed[i], sim: sim }; }
    }
    if (!best) return null;
    return { ch: best.ch, sim: best.sim, margin: best.sim - (second ? second.sim : 0) };
  }

  function blurGrid(f, gw, gh) {
    var o = new Float32Array(f.length);
    for (var y = 0; y < gh; y++) {
      for (var x = 0; x < gw; x++) {
        var s2 = 0, n = 0;
        for (var dy = -1; dy <= 1; dy++) {
          for (var dx = -1; dx <= 1; dx++) {
            var ny = y + dy, nx = x + dx;
            if (ny >= 0 && ny < gh && nx >= 0 && nx < gw) { s2 += f[ny * gw + nx]; n++; }
          }
        }
        o[y * gw + x] = s2 / n;
      }
    }
    return o;
  }

  function buildFeature(getter, bw, bh) {
    var f = gridFeature(getter, bw, bh, GW, GH);
    var c = gridFeature(getter, bw, bh, CW, CH);
    var pr = profiles(f, GW, GH);
    return { grid: f, soft: blurGrid(f, GW, GH), coarse: c, row: pr.row, col: pr.col, ar: bw / bh };
  }

  /* 单个字符块 → 特征 */
  function charFeature(bin, w, h, boxCrop) {
    var box = boxCrop || inkBox(bin, w, h);
    if (!box) return null;
    return buildFeature(function (x, y) {
      return bin[(box.y0 + y) * w + (box.x0 + x)] ? 1 : 0;
    }, box.w, box.h);
  }

  function matchChar(feat, allowed) {
    var best = null, second = null;
    for (var i = 0; i < allowed.length; i++) {
      var vs = TEMPLATE.map[allowed[i]];
      if (!vs) continue;
      var sim = -2;
      for (var v = 0; v < vs.length; v++) {
        var t = vs[v];
        var s = 0.28 * corr(feat.grid, t.grid)
          + 0.22 * corr(feat.soft, t.soft)
          + 0.18 * corr(feat.coarse, t.coarse)
          + 0.19 * corr(feat.row, t.row)
          + 0.13 * corr(feat.col, t.col);
        /* 长宽比差太多的扣分，但不直接排除（'1' 被切窄是常态） */
        s -= Math.min(0.20, Math.abs(Math.log((feat.ar + 1e-3) / (t.ar + 1e-3))) * 0.10);
        if (s > sim) sim = s;
      }
      if (!best || sim > best.sim) { second = best; best = { ch: allowed[i], sim: sim }; }
      else if (!second || sim > second.sim) { second = { ch: allowed[i], sim: sim }; }
    }
    if (!best) return { ch: '?', sim: 0, margin: 0 };
    var margin = best.sim - (second ? second.sim : 0);
    return { ch: best.ch, sim: best.sim, margin: margin };
  }

  /* ---------------------------------------------------------- 增强 */
  function enhanceCanvas(warped, amount) {
    if (amount <= 0) return warped.canvas;
    var w = warped.width, h = warped.height;
    var cv = makeCanvas(w, h);
    var ctx = cv.getContext('2d');
    ctx.drawImage(warped.canvas, 0, 0);
    var img = ctx.getImageData(0, 0, w, h);
    var d = img.data;
    /* 对比度拉伸（CLAHE 的穷人版：先算 2%/98% 分位，再线性拉伸） */
    var hist = new Array(256);
    for (var i = 0; i < 256; i++) hist[i] = 0;
    var gray = new Uint8Array(w * h);
    for (var p = 0, k = 0; p < d.length; p += 4, k++) {
      var l = (0.299 * d[p] + 0.587 * d[p + 1] + 0.114 * d[p + 2]) | 0;
      gray[k] = l;
      hist[l]++;
    }
    var total = w * h, lo = 0, hi = 255, acc = 0;
    for (var a = 0; a < 256; a++) { acc += hist[a]; if (acc > total * 0.02) { lo = a; break; } }
    acc = 0;
    for (var b = 255; b >= 0; b--) { acc += hist[b]; if (acc > total * 0.02) { hi = b; break; } }
    var span = Math.max(24, hi - lo);
    /* unsharp：中心像素减去邻域均值，补偿模糊 */
    for (var y = 0; y < h; y++) {
      for (var x = 0; x < w; x++) {
        var idx = y * w + x;
        var v = gray[idx];
        var blur = (gray[idx] * 4 + gray[Math.max(0, idx - 1)] + gray[Math.min(w * h - 1, idx + 1)]
          + gray[Math.max(0, idx - w)] + gray[Math.min(w * h - 1, idx + w)]) / 8;
        v = v + (v - blur) * amount;
        v = ((v - lo) / span) * 255;
        v = clamp(v, 0, 255);
        var o = idx * 4;
        d[o] = d[o + 1] = d[o + 2] = v;
      }
    }
    ctx.putImageData(img, 0, 0);
    return cv;
  }

  /* ---------------------------------------------------------- 版式 */
  function checkFormat(text) {
    var violations = [], corrections = [];
    var chars = text.split('');
    var n = chars.length;
    var type = 'standard', typeName = '普通蓝牌/黄牌';
    if (n === 8) { type = 'new_energy'; typeName = '新能源绿牌（8 位）'; }
    else if (n === 7) {
      if (chars[0] === '使' || chars[0] === '领') { type = 'special'; typeName = '使领馆牌'; }
      else if (chars.indexOf('学') >= 0) { type = 'special'; typeName = '教练牌'; }
      else if (chars.indexOf('警') >= 0) { type = 'special'; typeName = '警用牌'; }
      else if (chars.indexOf('挂') >= 0) { type = 'special'; typeName = '挂车牌'; }
    } else { type = 'unknown'; typeName = '位数不合规'; }

    for (var i = 0; i < n; i++) {
      var set = i === 0 ? POS0 : i === 1 ? POS1
        : (n === 7 && i === n - 1 ? POSLAST : POSN);
      if (set.indexOf(chars[i]) >= 0) continue;
      /* 该位不合法 —— 看看形近字里有没有合法的，有才动手 */
      var cand = (CONFUSE[chars[i]] || '').split('');
      var fixed = null;
      for (var c = 0; c < cand.length; c++) {
        if (set.indexOf(cand[c]) >= 0) { fixed = cand[c]; break; }
      }
      if (fixed) {
        corrections.push({ pos: i, from: chars[i], to: fixed });
        chars[i] = fixed;
      } else {
        violations.push({ pos: i, ch: chars[i], msg: '第' + (i + 1) + '位字符「' + chars[i] + '」不符合车牌版式' });
      }
    }
    var out = chars.join('');
    var score = Math.max(0.15, 1 - 0.22 * violations.length - 0.04 * corrections.length);
    if (n !== 7 && n !== 8) score *= 0.7;
    return {
      text: out, raw_text: text, plate_type: type, type_name: typeName,
      valid: violations.length === 0,
      format_score: score, corrections: corrections, violations: violations
    };
  }

  /* ---------------------------------------------------------- 单牌识别 */
  function readPlate(img, w, h, cand, sc, timings) {
    var tDet = now();
    var outW = clamp(Math.round(cand.h * 3.9), 120, 620);
    var warped = warp(img, w, h, cand, outW);
    var ww = warped.width, wh = warped.height;
    timings.rectify += now() - tDet;

    var tQ = now();
    var wctx = warped.canvas.getContext('2d');
    var wdata = wctx.getImageData(0, 0, ww, wh);
    var wgray = toGray(wdata, ww, wh);
    var quality = assess(wgray, ww, wh, warped.angle);
    /* 底色纯度：用来把「格栅 / 车身 / 轮毂」这类伪候选压下去 */
    quality.purity = +bimodality(wgray).toFixed(3);
    timings.quality += now() - tQ;

    var tE = now();
    var enhanced = enhanceCanvas(warped, sc.sharpen);
    timings.enhance += now() - tE;

    /* ---- 多假设：二值化策略 × 增强/原始，按「切出来像不像车牌」选优 */
    var tR = now();
    var hyps = [];
    var baseGray = [];
    var baseSources = [{ name: 'warped', canvas: warped.canvas }];
    var variants = clamp(sc.variants, 2, 4);
    if (variants >= 3) baseSources.push({ name: 'enhanced', canvas: enhanced });
    if (variants >= 4) baseSources.push({ name: 'gray', canvas: enhanced });

    baseSources.forEach(function (src, si) {
      var ctx = src.canvas.getContext('2d');
      var id = ctx.getImageData(0, 0, ww, wh);
      var g = toGray(id, ww, wh);
      if (src.name === 'gray') {
        /* 第三变体：只看灰度，去掉颜色干扰（对黄牌/白牌有效） */
        for (var i = 0; i < g.length; i++) g[i] = g[i] * 0.85 + 12;
      }
      var thrGlobal = otsu(g);
      var modes = [
        { name: 'otsu-dark', bin: makeBin(g, thrGlobal, false) },
        { name: 'otsu-light', bin: makeBin(g, thrGlobal, true) }
      ];
      if (si === 0 && variants >= 3) modes.push({ name: 'adapt', bin: adaptiveBin(g, ww, wh, 0.86) });
      modes.forEach(function (m) {
        var cleaned = cleanInk(m.bin, ww, wh);
        if (!cleaned) return;
        cleaned = trimCols(trimRows(cleaned, ww, wh), ww, wh);
        var segs = segment(cleaned, ww, wh);
        var cs = charScoreOf(segs, wh);
        hyps.push({ bin: cleaned, segs: segs, score: cs, mode: m.name, src: src.name, gray: g });
      });
    });

    /* ---- 第二重多假设：按版面位数（7 位普通牌 / 8 位新能源牌）各切一遍，
       取整牌吻合度最高的那一组。用整牌打分而不是单字打分，是因为单字
       相似度会被"每个字都勉强对一点"的组合骗过去。 */
    var trials = [];
    hyps.forEach(function (h) {
      [7, 8].forEach(function (n) {
        var sg = segment(h.bin, ww, wh, n);
        if (!sg.length) return;
        var cs2 = [], pos = 0;
        sg.forEach(function (r) {
          var cw = r[1] - r[0] + 1;
          /* 末位不放开 学/警/挂/港/澳：实测放进候选集后，车牌尾部那块
             边框残留会被读成「挂」「澳」，反而把正常的字母数字挤掉。
             特殊号牌极少，先保住绝大多数普通牌的准确率。 */
          var set = pos === 0 ? POS0 : pos === 1 ? POS1 : POSN;
          var m = { ch: '?', sim: 0, margin: 0 };
          if (cw >= 2) {
            var sub = charBlock(h.bin, ww, wh, r[0], r[1]);
            var feat = charFeature(sub, cw, wh);
            if (feat) m = matchChar(feat, set);
            if (pos === 0 && feat) {
              var gf = provinceFeature(wgray, ww, sub, cw, wh, r[0]);
              if (gf) {
                var mg = matchProvince(gf, POS0);
                if (mg) m = { ch: mg.ch, sim: 0.45 * m.sim + 0.55 * mg.sim, margin: mg.margin };
              }
            }
          } else {
            m.sim = 0;
          }
          cs2.push({ char: m.ch, sim: m.sim, margin: m.margin, box: [r[0], r[1]], x: (r[0] + cw / 2) / ww });
          pos++;
        });
        if (cs2.length < 4) return;
        var rt = cs2.map(function (c) { return c.char; }).join('');
        var fm = checkFormat(rt);
        var ms = cs2.reduce(function (a, c) { return a + c.sim; }, 0) / cs2.length;
        var mm = cs2.reduce(function (a, c) { return a + Math.min(0.35, c.margin); }, 0) / cs2.length;
        /* 宽度规整度：正常车牌各位字宽接近，若切出半个字宽的碎片，
           说明切分把某个字劈开了——这种方案即使单字相似度高也不能要。 */
        var ws = sg.map(function (r) { return r[1] - r[0] + 1; }).sort(function (a, b) { return a - b; });
        var medW = ws[Math.floor(ws.length / 2)] || 1;
        var narrow = 0;
        sg.forEach(function (r) { if (r[1] - r[0] + 1 < medW * 0.62) narrow++; });

        var total = 0.48 * ms + 0.14 * (mm / 0.35) + 0.28 * fm.format_score
          + 0.10 * clamp(charScoreOf(sg, wh), 0, 1)
          - 0.13 * narrow
          + (n === 7 ? 0.03 : 0);                     /* 普通牌远多于新能源牌 */
        if (cs2.length !== n) total -= 0.32;          /* 位数没切准，重罚 */
        trials.push({ hyp: h, segs: sg, chars: cs2, rawText: rt, fmt: fm, n: n, total: total });
      });
    });
    trials.sort(function (a, b) { return b.total - a.total; });
    var T = trials[0];
    if (!T) {
      timings.recognize += now() - tR;
      return { text: '', raw_text: '', conf: 0.05, detection: detected0(cand, warped), quality: quality,
        format: { text: '', valid: false, format_score: 0, violations: [{ code: 'no_seg', msg: '切分失败' }] },
        recog: { text: '', chars: [], conf: 0, variant: '-', tried: hyps.length },
        warped: warped.canvas.toDataURL('image/jpeg', 0.82),
        enhanced: enhanced.toDataURL('image/jpeg', 0.82), binary: '', _warped: warped, _bin: null };
    }

    var chosen = T.hyp;
    var segs = T.segs;
    var chars = T.chars;
    var rawText = T.rawText;
    var fmt = T.fmt;

    /* 单字置信度：相似度为主，与次优的差距为辅 */
    chars.forEach(function (c) {
      var p = clamp(0.12 + (c.sim - 0.22) * 1.55, 0.02, 0.995);
      c.prob = p * (0.64 + 0.36 * clamp(c.margin / 0.10, 0, 1));
    });

    /* 版式纠错后字符数不变时，把纠正结果同步回字符序列 */
    if (fmt.text.length === chars.length) {
      for (var i2 = 0; i2 < chars.length; i2++) chars[i2].char = fmt.text.charAt(i2);
    }

    var probs = chars.map(function (c) { return c.prob; });
    var confMean = probs.length ? probs.reduce(function (a, b) { return a + b; }, 0) / probs.length : 0;
    var confMin = probs.length ? Math.min.apply(null, probs) : 0;
    timings.recognize += now() - tR;

    /* ---- 融合置信度：检测可信 + 字符平均 + 版式合规 + 切分质量，缺一不可 */
    var segQ = clamp(chosen.score, 0, 1);
    var detConf = clamp(cand.score * 1.12, 0, 0.99);
    /* 底色纯度只作弱加权：试过乘性放大，反而把「小尺寸真车牌」压死在
       伪候选之下（db.jpg 直接从 0.38 掉到 0）。经验是这块不能用力过猛。 */
    var conf = 0.26 * detConf + 0.46 * confMean + 0.16 * fmt.format_score + 0.12 * segQ
      + 0.06 * clamp(quality.purity || 0.5, 0, 1);
    if (chars.length < 6) conf *= 0.55;
    conf = clamp(conf, 0, 0.995);

    var detected = detected0(cand, warped);

    return {
      text: fmt.text,
      raw_text: rawText,
      conf: conf,
      detection: detected,
      quality: quality,
      format: fmt,
      recog: {
        text: fmt.text, conf_mean: confMean, conf_min: confMin, conf: conf,
        chars: chars, variant: chosen.mode + '/' + chosen.src, tried: hyps.length,
        layout: T.n
      },
      warped: warped.canvas.toDataURL('image/jpeg', 0.82),
      enhanced: enhanced.canvas ? enhanced.canvas.toDataURL('image/jpeg', 0.82) : enhanced.toDataURL('image/jpeg', 0.82),
      binary: binToCanvas(chosen.bin, ww, wh).toDataURL('image/png'),
      plate_score: T.total,
      _warped: warped,
      _bin: chosen.bin
    };
  }

  /* 检测结果 → 对外的 detection 结构（唯一实现，避免两处走样） */
  function detected0(cand, warped) {
    return {
      quad: [
        [cand.x0, cand.y0], [cand.x0 + cand.w, cand.y0],
        [cand.x0 + cand.w, cand.y0 + cand.h], [cand.x0, cand.y0 + cand.h]
      ],
      bbox: [cand.x0, cand.y0, cand.w, cand.h],
      score: clamp(cand.score * 1.12, 0, 0.99),
      source: cand.source,
      refined: true,
      height: Math.round(cand.h),
      angle: warped ? +warped.angle.toFixed(1) : 0
    };
  }

  function makeBin(gray, thr, lightIsInk) {
    var bin = new Uint8Array(gray.length);
    if (lightIsInk) {
      for (var i = 0; i < gray.length; i++) bin[i] = gray[i] > thr ? 1 : 0;
    } else {
      for (var j = 0; j < gray.length; j++) bin[j] = gray[j] <= thr ? 1 : 0;
    }
    return bin;
  }

  function binToCanvas(bin, w, h) {
    var cv = makeCanvas(w, h);
    var ctx = cv.getContext('2d');
    var id = ctx.createImageData(w, h);
    for (var i = 0; i < bin.length; i++) {
      var v = bin[i] ? 255 : 12;
      id.data[i * 4] = id.data[i * 4 + 1] = id.data[i * 4 + 2] = v;
      id.data[i * 4 + 3] = 255;
    }
    ctx.putImageData(id, 0, 0);
    return cv;
  }

  /* ---------------------------------------------------------- 决策 */
  function decide(plate, sc) {
    var reason, code, status, statusName;
    var thr = sc.conf_threshold;
    var fmt = plate.format;

    if (plate.detection.height < sc.min_plate_height) {
      status = 'rejected'; statusName = '识别不出'; code = 'small_plate';
      reason = '车牌像素高 ' + plate.detection.height + 'px，低于本场景门限 ' + sc.min_plate_height + 'px——即使认得也不作数';
    } else if (!fmt.valid && !sc.accept_ambiguous) {
      status = 'rejected'; statusName = '识别不出'; code = 'format_fail';
      reason = '版式校验不通过：' + fmt.violations[0].msg + '，本场景不接受不合规输出';
    } else if (plate.conf >= thr) {
      status = 'accepted'; statusName = '已识别'; code = 'ok';
      reason = '置信度 ' + plate.conf.toFixed(3) + ' ≥ 阈值 ' + thr.toFixed(2)
        + (fmt.corrections.length ? '，已按版式纠正 ' + fmt.corrections.length + ' 处' : '，版式校验通过');
    } else if (sc.accept_ambiguous && plate.conf >= thr - 0.12) {
      status = 'candidate'; statusName = '候选'; code = 'low_conf';
      reason = '置信度 ' + plate.conf.toFixed(3) + ' 介于 ' + (thr - 0.12).toFixed(2) + ' 与阈值 ' + thr.toFixed(2)
        + ' 之间，本场景允许带疑输出，交由人工目视确认';
    } else {
      status = 'rejected'; statusName = '识别不出'; code = 'low_conf';
      reason = '置信度 ' + plate.conf.toFixed(3) + ' < 阈值 ' + thr.toFixed(2) + '，按本场景的代价比主动拒识';
    }
    plate.status = status;
    plate.status_name = statusName;
    plate.reason = reason;
    plate.reason_code = code;
    plate.threshold = thr;
    return plate;
  }

  /* ---------------------------------------------------------- 叠框 */
  function drawOverlay(srcCanvas, w, h, plates) {
    var cv = makeCanvas(w, h);
    var ctx = cv.getContext('2d');
    ctx.drawImage(srcCanvas, 0, 0);
    plates.forEach(function (p, i) {
      var q = p.detection.quad;
      var color = p.status === 'accepted' ? '#4fd18b' : p.status === 'candidate' ? '#f2a93b' : '#ff7a70';
      ctx.lineWidth = Math.max(2, w / 420);
      ctx.strokeStyle = color;
      ctx.beginPath();
      ctx.moveTo(q[0][0], q[0][1]);
      for (var k = 1; k < q.length; k++) ctx.lineTo(q[k][0], q[k][1]);
      ctx.closePath();
      ctx.stroke();
      ctx.fillStyle = color;
      q.forEach(function (pt) {
        ctx.beginPath();
        ctx.arc(pt[0], pt[1], Math.max(2.5, w / 320), 0, Math.PI * 2);
        ctx.fill();
      });
      var label = (p.text || '?') + '  ' + p.conf.toFixed(2);
      ctx.font = '600 ' + Math.max(12, Math.round(w / 46)) + 'px -apple-system,"Microsoft YaHei",sans-serif';
      var tw = ctx.measureText(label).width + 10;
      var lx = clamp(q[0][0], 0, w - tw), ly = Math.max(0, q[0][1] - 24);
      ctx.fillStyle = 'rgba(6,13,20,.82)';
      ctx.fillRect(lx, ly, tw, 20);
      ctx.fillStyle = color;
      ctx.fillText(label, lx + 5, ly + 15);
      if (i === 0) {
        ctx.fillStyle = 'rgba(6,13,20,.5)';
        ctx.fillRect(lx, ly, tw, 20);
      }
    });
    return cv;
  }

  /* ---------------------------------------------------------- 主入口 */
  function recognize(source, scenarioKey) {
    var sc = SCENARIOS[scenarioKey] || SCENARIOS.parking;
    var t0 = now();
    var timings = { quality_pre: 0, detect: 0, rectify: 0, quality: 0, enhance: 0, recognize: 0, rules: 0, total: 0 };

    var natW = source.width || source.naturalWidth;
    var natH = source.height || source.naturalHeight;
    /* 上限 1200 长边：再大对准确率没帮助，只会拖慢 */
    var cap = 1200;
    var scale = Math.min(1, cap / Math.max(natW, natH));
    var w = Math.max(1, Math.round(natW * scale)), h = Math.max(1, Math.round(natH * scale));
    var cv = makeCanvas(w, h);
    var ctx = cv.getContext('2d');
    ctx.drawImage(source, 0, 0, w, h);
    var img = ctx.getImageData(0, 0, w, h);
    timings.quality_pre = now() - t0;

    buildTemplates();

    var tD = now();
    var det = detect(img, w, h, sc);
    timings.detect = now() - tD;

    var plates = [];
    if (det.cands.length) {
      det.cands.slice(0, sc.max_plates + 1).forEach(function (c) {
        try {
          var p = readPlate(img, w, h, c, sc, timings);
          if (p.recog.chars.length >= 3) plates.push(p);
        } catch (e) { /* 单块失败不影响其它候选 */ }
      });
    }

    var tR = now();
    plates.forEach(function (p) { decide(p, sc); });
    plates.sort(function (a, b) {
      var rank = { accepted: 0, candidate: 1, rejected: 2 };
      if (rank[a.status] !== rank[b.status]) return rank[a.status] - rank[b.status];
      /* 状态相同时，看「这块区域切出来像不像车牌」而不是只看置信度：
         格栅、车标这类伪候选偶尔能凑出高置信的错字，但切分永远不规整。 */
      var sa = (a.plate_score || 0), sb = (b.plate_score || 0);
      if (Math.abs(sa - sb) > 0.05) return sb - sa;
      return b.conf - a.conf;
    });
    timings.rules = now() - tR;

    var best = plates[0] || null;
    if (!best) {
      best = {
        text: '', raw_text: '', conf: 0,
        status: 'rejected', status_name: '识别不出', reason_code: 'det_fail',
        reason: '没有找到符合车牌长宽比与尺寸的候选区域——' +
          (det.diag.edgeMean !== undefined
            ? '颜色先验与边缘兜底都没命中（边缘均值 ' + det.diag.edgeMean + '）'
            : '颜色先验未命中，可换一个场景（手持场景会放宽颜色与角度限制）'),
        threshold: sc.conf_threshold,
        detection: { quad: [], bbox: [0, 0, 0, 0], score: 0, source: 'none', refined: false, height: 0, angle: 0 },
        quality: null, format: { text: '', raw_text: '', plate_type: 'unknown', type_name: '—', valid: false, format_score: 0, corrections: [], violations: [] },
        recog: { text: '', conf_mean: 0, conf_min: 0, conf: 0, chars: [], variant: '—', tried: 0 },
        warped: '', enhanced: '', binary: ''
      };
    }

    var overlay = drawOverlay(cv, w, h, plates.filter(function (p) { return p.detection.quad.length; }));
    timings.total = now() - t0;

    return {
      ok: true,
      engine: 'browser-v2',
      scenario: sc.key,
      scenario_name: sc.name,
      params: sc,
      width: w, height: h,
      original: cv.toDataURL('image/jpeg', 0.9),
      overlay: overlay.toDataURL('image/jpeg', 0.9),
      plates: plates,
      best: best,
      quality_pre: best.quality,
      detections: det.cands.length,
      diagnosis: det.diag,
      timings: timings
    };
  }

  /* ---------------------------------------------------------- 自测
     用内置 9 张样例对标真值，算出引擎真实的字符准确率与整牌准确率。
     这个数字是在用户浏览器里当场跑出来的，不是写死的。 */
  var GT = {
    'base.jpg': '皖AN6085',
    'blur.jpg': '皖AX186J',
    'challenge.jpg': '皖ANRQ10',
    'db.jpg': '赣D15M48',
    'fn.jpg': '',
    'green.jpg': '皖AD09876',
    'rotate.jpg': '皖A9F3K2',
    'tilt.jpg': '皖A8JC23',
    'weather.jpg': '皖A533R8'
  };

  function levenshtein(a, b) {
    var m = a.length, n = b.length;
    if (!m) return n;
    if (!n) return m;
    var prev = new Array(n + 1), cur = new Array(n + 1);
    for (var j = 0; j <= n; j++) prev[j] = j;
    for (var i = 1; i <= m; i++) {
      cur[0] = i;
      for (var k = 1; k <= n; k++) {
        cur[k] = Math.min(prev[k] + 1, cur[k - 1] + 1, prev[k - 1] + (a[i - 1] === b[k - 1] ? 0 : 1));
      }
      prev = cur.slice();
    }
    return prev[n];
  }

  function charAccuracy(pred, gt) {
    if (!gt) return null;
    var n = Math.max(pred.length, gt.length);
    if (!n) return null;
    return 1 - levenshtein(pred, gt) / n;
  }

  var api = {
    SCENARIOS: SCENARIOS,
    GT: GT,
    _debug: {
      colorMask: colorMask, label: label, close: close, detect: detect,
      segment: segment, readPlate: readPlate, warp: warp, otsu: otsu,
      makeBin: makeBin, charScoreOf: charScoreOf, cleanInk: cleanInk, labelIds: labelIds, binToCanvas: binToCanvas, toGray: toGray, enhanceCanvas: enhanceCanvas,
      adaptiveBin: adaptiveBin, charBlock: charBlock, bimodality: bimodality, provinceFeature: provinceFeature, matchProvince: matchProvince, trimRows: trimRows, trimCols: trimCols, templates: function () { return TEMPLATE; }, charFeature: charFeature, matchChar: matchChar, scanPlate: function (src, scKey) {
        /* 强制跑一遍检测，把候选原样吐出来，方便调参 */
        var sc = SCENARIOS[scKey] || SCENARIOS.parking;
        var cv = makeCanvas(src.naturalWidth, src.naturalHeight);
        var ctx = cv.getContext('2d');
        ctx.drawImage(src, 0, 0);
        var img = ctx.getImageData(0, 0, cv.width, cv.height);
        buildTemplates();
        return detect(img, cv.width, cv.height, sc);
      }
    },
    recognize: recognize,
    buildTemplates: buildTemplates,
    levenshtein: levenshtein,
    charAccuracy: charAccuracy,
    version: '2.0'
  };

  root.HYJJ_ENGINE = api;
})(window);
