/* ============================================================
   火眼金睛 · 浏览器端实时车牌识别引擎 (v3)
   ------------------------------------------------------------
   全流程纯前端，无后端、无模型权重下载：
     质量预检 → 车牌定位（底色掩膜 + 旋转矩形 + 边缘兜底）
     → 倾角精修裁切 → 底色专用通道 + 自动极性二值化
     → 连通域清洗 + 投影切分 → 烘焙模板匹配识别
     → 版式约束纠错 → 场景阈值决策

   v3 相对于 v2 的关键变化：
     1) 检测不再假设车牌水平：用颜色连通域的主轴求「旋转矩形」，
        侧翻 90° 的车牌也能拿到正确长宽比；倾斜角超出场景容忍度才扣分。
     2) 裁切后做一次小角度搜索（垂直投影最锐者胜），抵消主轴角偏差。
     3) 二值化按车牌底色选通道（蓝/黄看红通道、绿看绿通道）并自动定极性，
        不再对深色夜景牌、偏色绿牌一律用灰度 Otsu。
     4) 模板由 templates.js 预烘焙（多字体），不依赖访客设备字体。
     5) 识别同时返回每个位置的次优候选，供页面做人工纠错。
   ============================================================ */
(function (root) {
  'use strict';

  /* ---------------------------------------------------------- 字符集 */
  var PROVINCE = '京津冀晋蒙辽吉黑沪苏浙皖闽赣鲁豫鄂湘粤桂琼渝川贵云藏陕甘青宁新';
  var EMBASSY = '使领';
  var SUFFIX = '学警挂港澳';
  var LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ';      /* 车牌不用 I / O */
  var DIGITS = '0123456789';
  var ALNUM = DIGITS + LETTERS;

  var POS0 = PROVINCE + EMBASSY;
  var POS1 = LETTERS;
  var POSN = ALNUM;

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
     选场景 = 换一组真正参与计算的数字：阈值工作点、最小车牌高、
     容忍倾角、启用底色、二值化假设路数、锐化强度。 */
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
      angle_tolerance: 28,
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
      angle_tolerance: 45,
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
      angle_tolerance: 38,
      colors: ['blue', 'yellow', 'green', 'white'],
      variants: 3,
      sharpen: 0.6,
      target_er: 0.005,
      target_rr: 0.01,
      business_logic: '不确定的进复核队列，不直接丢弃，也不直接采信'
    }
  };

  /* ---------------------------------------------------------- 小工具 */
  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
  function now() { return (root.performance && performance.now) ? performance.now() : Date.now(); }
  function deg(rad) { return rad * 180 / Math.PI; }
  function rad(d) { return d * Math.PI / 180; }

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

  function closeH(mask, w, h, r) {
    var a = windowFilter(mask, w, h, r, true, true);
    return windowFilter(a, w, h, r, false, true);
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
        if (iou(list[i].box, out[j].box) > thr) { keep = false; break; }
      }
      if (keep) out.push(list[i]);
    }
    return out;
  }

  /* ---------------------------------------------------------- 连通域
     与 v2 的差别：同时统计二阶矩，并保留像素索引，用来求「旋转矩形」。 */
  function labelComps(mask, w, h, minArea, withPixels) {
    var seen = new Uint8Array(w * h);
    var stack = new Int32Array(w * h);
    var comps = [];
    for (var i = 0; i < w * h; i++) {
      if (!mask[i] || seen[i]) continue;
      var sp = 0;
      stack[sp++] = i;
      seen[i] = 1;
      var area = 0, x0 = w, y0 = h, x1 = 0, y1 = 0;
      var sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0;
      var pixels = withPixels ? [] : null;
      while (sp > 0) {
        var p = stack[--sp];
        var px = p % w, py = (p / w) | 0;
        area++;
        if (px < x0) x0 = px; if (px > x1) x1 = px;
        if (py < y0) y0 = py; if (py > y1) y1 = py;
        sx += px; sy += py; sxx += px * px; syy += py * py; sxy += px * py;
        if (pixels) pixels.push(p);
        if (px > 0 && mask[p - 1] && !seen[p - 1]) { seen[p - 1] = 1; stack[sp++] = p - 1; }
        if (px < w - 1 && mask[p + 1] && !seen[p + 1]) { seen[p + 1] = 1; stack[sp++] = p + 1; }
        if (py > 0 && mask[p - w] && !seen[p - w]) { seen[p - w] = 1; stack[sp++] = p - w; }
        if (py < h - 1 && mask[p + w] && !seen[p + w]) { seen[p + w] = 1; stack[sp++] = p + w; }
      }
      if (area < minArea) continue;
      var mx = sx / area, my = sy / area;
      var vx = sxx / area - mx * mx, vy = syy / area - my * my, cxy = sxy / area - mx * my;
      var angle = 0.5 * Math.atan2(2 * cxy, (vx - vy) || 1e-6);
      comps.push({
        area: area, x0: x0, y0: y0, x1: x1, y1: y1, w: x1 - x0 + 1, h: y1 - y0 + 1,
        cx: mx, cy: my, angle: angle, pixels: pixels,
        fill: area / ((x1 - x0 + 1) * (y1 - y0 + 1))
      });
    }
    return comps;
  }

  /* 最小面积外接矩形：比 PCA 稳，侧翻 90° 或毛边多的连通域也不会把方向带偏。
     在 0~180° 粗扫 3° + 细扫 0.5°，用像素坐标直接求投影跨度。 */
  function minAreaRect(comp, w) {
    var px = comp.pixels, n = px.length;
    var step = Math.max(1, Math.floor(n / 700));
    var xs = [], ys = [];
    for (var i = 0; i < n; i += step) { var p = px[i]; xs.push(p % w); ys.push((p / w) | 0); }
    var bestA = 0, bestArea = 1e18;
    function scan(a, from, to, inc) {
      for (var d = from; d <= to; d += inc) {
        var c = Math.cos(rad(d)), s = Math.sin(rad(d));
        var u0 = 1e9, u1 = -1e9, v0 = 1e9, v1 = -1e9;
        for (var k = 0; k < xs.length; k++) {
          var u = xs[k] * c + ys[k] * s, v = -xs[k] * s + ys[k] * c;
          if (u < u0) u0 = u; if (u > u1) u1 = u;
          if (v < v0) v0 = v; if (v > v1) v1 = v;
        }
        var area = (u1 - u0) * (v1 - v0);
        if (area < bestArea) { bestArea = area; bestA = d; }
      }
    }
    scan(0, 0, 177, 3);
    scan(0, bestA - 3, bestA + 3, 0.5);
    var c2 = Math.cos(rad(bestA)), s2 = Math.sin(rad(bestA));
    var a0 = 1e9, a1 = -1e9, b0 = 1e9, b1 = -1e9;
    for (var j = 0; j < n; j++) {
      var q = px[j], x = q % w, y = (q / w) | 0;
      var uu = x * c2 + y * s2, vv = -x * s2 + y * c2;
      if (uu < a0) a0 = uu; if (uu > a1) a1 = uu;
      if (vv < b0) b0 = vv; if (vv > b1) b1 = vv;
    }
    var L = a1 - a0, H = b1 - b0;
    /* 中心直接用当前坐标系算，任何角度归一化都不影响中心点 */
    var uc = (a0 + a1) / 2, vc = (b0 + b1) / 2;
    var cx = uc * c2 - vc * s2, cy = uc * s2 + vc * c2;
    var d2 = bestA;
    if (L < H) { var t = L; L = H; H = t; d2 += 90; }
    while (d2 <= -90) d2 += 180;
    while (d2 > 90) d2 -= 180;
    var ang = rad(d2);
    return { cx: cx, cy: cy, L: L, H: H, ang: ang, deg: d2, c: Math.cos(ang), s: Math.sin(ang) };
  }

  /* 候选区「像不像一块车牌」：把候选按旋转矩形裁出来，二值化后看列投影能切出
     几段字符状墨迹、墨迹占比是否在合理区间。格栅、车身、背景色块的横条纹
     在这里会被刷掉——这是颜色先验最容易踩的坑（橙光下的白色车身会被当成黄牌）。 */
  function candidateLikeness(img, w, h, cand) {
    var ar = clamp(cand.L / cand.H, 2.2, 4.0);
    var oH = 44, oW = Math.round(oH * ar);
    var cv = warpRect(img, w, h, cand.cx, cand.cy, cand.L, cand.H, cand.ang, oW, oH, 1.0, 1.05);
    var d = cv.getContext('2d').getImageData(0, 0, oW, oH).data;
    var g = channelOf(d, oW, oH, cand.kind === 'edge' ? 'gray' : cand.kind);
    var thr = otsu(g), light;
    if (cand.kind === 'edge' || cand.kind === 'white') {
      var cnt = 0;
      for (var i = 0; i < g.length; i++) if (g[i] > thr) cnt++;
      var rLight = cnt / g.length;
      light = Math.abs(rLight - 0.22) < Math.abs((1 - rLight) - 0.22);
    } else light = inkIsLight(cand.kind);
    var bin = makeBin(g, thr, light);

    var col = new Float32Array(oW), row = new Float32Array(oH), ink = 0;
    for (var y = 0; y < oH; y++) {
      for (var x = 0; x < oW; x++) {
        if (bin[y * oW + x]) { col[x]++; row[y]++; ink++; }
      }
    }
    /* 只取中间一段：上下边缘容易混进保险杠、车身、阴影，会把字符段粘连或垫高底噪 */
    var y0 = Math.round(oH * 0.13), y1 = oH - y0;
    var bandInk = 0;
    for (var y2 = y0; y2 < y1; y2++) bandInk += row[y2];
    var inkRatio = bandInk / (oW * (y1 - y0));
    if (inkRatio < 0.03 || inkRatio > 0.55) return { runs: 0, ink: +inkRatio.toFixed(3), score: 0 };

    var sm = new Float32Array(oW);
    for (var j = 0; j < oW; j++) {
      var seg = 0;
      for (var yy2 = Math.max(0, j - 1); yy2 <= Math.min(oW - 1, j + 1); yy2++) {
        for (var yb = y0; yb < y1; yb++) if (bin[yb * oW + yy2]) seg++;
      }
      sm[j] = (seg / 4);
    }
    var mx = 0;
    for (var m = 0; m < oW; m++) if (sm[m] > mx) mx = sm[m];
    var th = Math.max(1.1, mx * 0.16);
    var runs = 0, inRun = false, runW = 0, wide = 0, narrow = 0, widthSum = 0;
    for (var k = 0; k <= oW; k++) {
      var on = k < oW && sm[k] > th;
      if (on) { if (!inRun) { inRun = true; runW = 0; } runW++; }
      else if (inRun) {
        inRun = false;
        if (runW >= 1) {
          runs++; widthSum += runW;
          var exp = (oW / 7.4);
          if (runW > exp * 1.9) wide++;
          if (runW < exp * 0.38) narrow++;
        }
      }
    }
    if (runs < 3) return { runs: runs, ink: inkRatio, score: 0.05 };
    var runScore = 0;
    [7, 8].forEach(function (n) {
      var s = 1 - clamp(Math.abs(runs - n) * 0.24, 0, 1);
      if (runs === n) s = 1;
      if (s > runScore) runScore = s;
    });
    var inkScore = Math.exp(-Math.pow((inkRatio - 0.21) / 0.17, 2));
    var regScore = 1 - clamp((narrow * 0.5 + wide * 0.7) / 3, 0, 1);
    var score = clamp(0.58 * runScore + 0.22 * inkScore + 0.20 * regScore, 0, 1);
    return { runs: runs, ink: +inkRatio.toFixed(3), wide: wide, narrow: narrow, score: score };
  }

  /* 连通域像素 → 旋转矩形（主轴方向上的紧包围盒） */
  function orientedBox(comp, w) { return minAreaRect(comp, w); }

  /* 旋转矩形的轴对齐外接框（用于 NMS） */
  function rectBBox(cx, cy, L, H, c, s, m) {
    var hl = L / 2 * (m || 1), hh = H / 2 * (m || 1);
    var ex = Math.abs(hl * c) + Math.abs(hh * s);
    var ey = Math.abs(hl * s) + Math.abs(hh * c);
    return { x0: cx - ex, y0: cy - ey, w: ex * 2, h: ey * 2 };
  }

  /* ---------------------------------------------------------- 底色掩膜 */
  function colorMask(img, w, h, kind, satMin, valMin) {
    var d = img.data, out = new Uint8Array(w * h);
    var hLo = 0, hHi = 0;
    if (kind === 'blue') { hLo = 185; hHi = 265; }
    else if (kind === 'yellow') { hLo = 11; hHi = 64; }
    else if (kind === 'green') { hLo = 68; hHi = 185; }

    for (var i = 0, p = 0; i < out.length; i++, p += 4) {
      var r = d[p], g = d[p + 1], b = d[p + 2];
      var mx = r > g ? (r > b ? r : b) : (g > b ? g : b);
      var mn = r < g ? (r < b ? r : b) : (g < b ? g : b);
      var v = mx / 255;
      if (v < valMin) continue;
      if (kind === 'white') {
        if ((mx - mn) / (mx || 1) < satMin && v > 0.60) out[i] = 1;
        continue;
      }
      var delta = mx - mn;
      if (mx === 0 || delta / mx < satMin) continue;
      var hh;
      if (mx === r) hh = 60 * (((g - b) / delta) % 6);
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
    var minArea = Math.max(240, w * h * 0.0003);
    var cands = [];
    var diag = { masks: {}, tried: [], counts: {}, edge: false };

    var params = {
      blue: [0.24, 0.10],
      yellow: [0.30, 0.24],
      green: [0.13, 0.07],
      white: [0.08, 0.55]
    };

    function addCand(ob, fill, kind, source, arCenter) {
      var ar = ob.L / ob.H;
      if (ar < 1.70 || ar > 5.40) return;
      if (ob.H < 11 || ob.L < 30) return;
      var aspect = Math.exp(-Math.pow(Math.log(ar / arCenter), 2) / 0.20);
      var sizeScore = clamp(ob.H / 70, 0.15, 1);
      var fillScore = clamp(1 - Math.abs(fill - 0.72) * 2.2, 0, 1);
      var geom = 0.50 * aspect + 0.25 * sizeScore + 0.25 * fillScore;
      if (kind === 'white') geom *= 0.88;
      cands.push({
        cx: ob.cx, cy: ob.cy, L: ob.L, H: ob.H, ang: ob.ang, angle: ob.deg,
        kind: kind, source: source, fill: fill, geom: geom, ar: ar,
        box: rectBBox(ob.cx, ob.cy, ob.L, ob.H, ob.c, ob.s, 1.0),
        like: null, score: geom
      });
    }

    sc.colors.forEach(function (kind) {
      var p = params[kind] || [0.3, 0.2];
      var m = colorMask(img, w, h, kind, p[0], p[1]);
      diag.masks[kind] = m;
      diag.tried.push(kind);
      var mc = close(m, w, h, 2);
      var comps = labelComps(mc, w, h, minArea, true);
      diag.counts[kind] = comps.length;
      comps.forEach(function (c) {
        if (c.w < 24 || c.h < 11) return;
        var ob = minAreaRect(c, w);
        addCand(ob, c.area / (ob.L * ob.H), kind, 'color-' + kind, kind === 'green' ? 3.25 : 3.12);
      });
    });

    /* 颜色候选逐个做「像不像车牌」的核对；边缘兜底始终参与，兜住偏色、夜景、白牌等底色先验失灵的情况 */
    cands.forEach(function (c) { c.like = candidateLikeness(img, w, h, c); });
    {
      diag.edge = true;
      var g = toGray(img, w, h);
      var edge = new Uint8Array(w * h);
      var sum = 0, sum2 = 0, n = 0;
      for (var y = 1; y < h - 1; y++) {
        for (var x = 1; x < w - 1; x++) {
          var i = y * w + x;
          var gx = Math.abs(g[i + 1] - g[i - 1]);
          var gy = Math.abs(g[i + w] - g[i - w]);
          var val = gx * 0.8 + gy * 0.2;
          if (val > 26) edge[i] = 1;
          sum += val; sum2 += val * val; n++;
        }
      }
      var mean = sum / n, sd = Math.sqrt(Math.max(0, sum2 / n - mean * mean));
      diag.edgeMean = Math.round(mean); diag.edgeSd = Math.round(sd);
      var ec = closeH(edge, w, h, 6);
      var comps2 = labelComps(ec, w, h, minArea, true);
      diag.counts.edge = comps2.length;
      var before = cands.length;
      comps2.forEach(function (c) {
        if (c.w < 34 || c.h < 12) return;
        var ob = minAreaRect(c, w);
        addCand(ob, c.area / (ob.L * ob.H), 'edge', 'edge', 3.08);
      });
      for (var ci = before; ci < cands.length; ci++) cands[ci].like = candidateLikeness(img, w, h, cands[ci]);
    }

    var tol = sc.angle_tolerance || 30;
    cands.forEach(function (c) {
      var lk = c.like || { score: 0, runs: 0 };
      c.score = 0.42 * c.geom + 0.58 * lk.score;
      if (c.kind === 'edge') c.score *= 0.93;
      var over = Math.abs(c.angle) - tol;
      if (over > 0) c.score *= Math.max(0.35, 1 - over / 45);
    });
    if (root.HYJJ_DEBUG_ALL) {
      cands.sort(function (a, b) { return b.score - a.score; });
      return { cands: cands.slice(0, 40), ms: now() - t0, diag: diag };
    }
    var finals = cands.filter(function (c) { return c.like && c.like.score >= 0.20; });
    /* 只在「同来源同底色」的候选之间做非极大抑制：同一块车牌常同时被颜色先验和
       边缘兜底命中，二者是互相竞争的假设，都交给后面逐块实读、按读出的质量定胜负。 */
    var groups = {};
    finals.forEach(function (c) {
      var k = c.source + '|' + c.kind;
      (groups[k] = groups[k] || []).push(c);
    });
    var kept = [];
    Object.keys(groups).forEach(function (k) { kept = kept.concat(nms(groups[k], 0.30)); });
    kept.sort(function (a, b) { return b.score - a.score; });
    var limit = Math.min(6, Math.max(3, sc.max_plates + 3));
    return { cands: kept.slice(0, limit), ms: now() - t0, diag: diag };
  }

  /* ---------------------------------------------------------- 旋转裁切 */
  function warpRect(img, w, h, cx, cy, L, H, angRad, oW, oH, mx, my) {
    var c = Math.cos(angRad), s = Math.sin(angRad);
    var hl = L / 2 * (mx || 1.02), hh = H / 2 * (my || 1.06);
    var cv = makeCanvas(oW, oH);
    var ctx = cv.getContext('2d');
    var out = ctx.createImageData(oW, oH);
    var od = out.data, sd = img.data;
    for (var v = 0; v < oH; v++) {
      var fy = (v / (oH - 1) * 2 - 1) * hh;
      for (var u = 0; u < oW; u++) {
        var fx = (u / (oW - 1) * 2 - 1) * hl;
        var sx = cx + fx * c - fy * s;
        var sy = cy + fx * s + fy * c;
        var o = (v * oW + u) * 4;
        if (sx < 0 || sy < 0 || sx > w - 1.001 || sy > h - 1.001) {
          od[o] = od[o + 1] = od[o + 2] = 12; od[o + 3] = 255;
          continue;
        }
        var x0 = sx | 0, y0 = sy | 0;
        var dx = sx - x0, dy = sy - y0;
        var p00 = (y0 * w + x0) * 4, p10 = p00 + 4;
        var p01 = p00 + w * 4, p11 = p01 + 4;
        for (var ch = 0; ch < 3; ch++) {
          var top = sd[p00 + ch] * (1 - dx) + sd[p10 + ch] * dx;
          var bot = sd[p01 + ch] * (1 - dx) + sd[p11 + ch] * dx;
          od[o + ch] = top * (1 - dy) + bot * dy;
        }
        od[o + 3] = 255;
      }
    }
    ctx.putImageData(out, 0, 0);
    return cv;
  }

  /* 底色 → 最佳灰度通道：蓝/黄牌背景与字在红通道反差最大，绿牌在绿通道 */
  function channelOf(data, w, h, kind) {
    var g = new Float32Array(w * h), d = data;
    for (var i = 0, p = 0; i < g.length; i++, p += 4) {
      if (kind === 'blue' || kind === 'yellow') g[i] = d[p];
      else if (kind === 'green') g[i] = d[p + 1];
      else g[i] = 0.299 * d[p] + 0.587 * d[p + 1] + 0.114 * d[p + 2];
    }
    return g;
  }

  function inkIsLight(kind) { return kind === 'blue'; }

  function otsu(gray) {
    var hist = new Float64Array(256);
    for (var k = 0; k < gray.length; k++) hist[clamp(gray[k] | 0, 0, 255)]++;
    var total = gray.length, sum = 0;
    for (var t = 0; t < 256; t++) sum += t * hist[t];
    var sumB = 0, wB = 0, best = -1, thr = 128;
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

  function makeBin(gray, thr, lightIsInk) {
    var bin = new Uint8Array(gray.length);
    if (lightIsInk) {
      for (var i = 0; i < gray.length; i++) bin[i] = gray[i] > thr ? 1 : 0;
    } else {
      for (var j = 0; j < gray.length; j++) bin[j] = gray[j] <= thr ? 1 : 0;
    }
    return bin;
  }

  /* 分块自适应均值二值化（应对阴影/反光）：按极性输出墨迹为 1 */
  function adaptiveBin(gray, w, h, lightIsInk, ratio) {
    var out = new Uint8Array(w * h);
    var r = Math.max(5, Math.round(h / 5));
    var intg = new Float64Array((w + 1) * (h + 1));
    for (var y = 0; y < h; y++) {
      var rowSum = 0;
      for (var x = 0; x < w; x++) {
        rowSum += gray[y * w + x];
        intg[(y + 1) * (w + 1) + (x + 1)] = intg[y * (w + 1) + (x + 1)] + rowSum;
      }
    }
    for (var y2 = 0; y2 < h; y2++) {
      var ya = Math.max(0, y2 - r), yb = Math.min(h - 1, y2 + r);
      for (var x2 = 0; x2 < w; x2++) {
        var xa = Math.max(0, x2 - r), xb = Math.min(w - 1, x2 + r);
        var sum = intg[(yb + 1) * (w + 1) + (xb + 1)] - intg[ya * (w + 1) + (xb + 1)]
          - intg[(yb + 1) * (w + 1) + xa] + intg[ya * (w + 1) + xa];
        var mean = sum / ((yb - ya + 1) * (xb - xa + 1));
        var v = gray[y2 * w + x2];
        out[y2 * w + x2] = lightIsInk ? (v > mean * ratio ? 1 : 0) : (v < mean * ratio ? 1 : 0);
      }
    }
    return out;
  }

  /* 对比度拉伸 + unsharp（对指定通道增强） */
  function enhanceChannel(gray, w, h, amount) {
    var lo = 0, hi = 255, n = gray.length;
    var hist = new Float64Array(256);
    for (var k = 0; k < n; k++) hist[clamp(gray[k] | 0, 0, 255)]++;
    var acc = 0;
    for (var a = 0; a < 256; a++) { acc += hist[a]; if (acc > n * 0.02) { lo = a; break; } }
    acc = 0;
    for (var b = 255; b >= 0; b--) { acc += hist[b]; if (acc > n * 0.02) { hi = b; break; } }
    var span = Math.max(24, hi - lo);
    var out = new Float32Array(n);
    for (var y = 0; y < h; y++) {
      for (var x = 0; x < w; x++) {
        var idx = y * w + x;
        var v = gray[idx];
        if (amount > 0) {
          var up = y > 0 ? idx - w : idx, dn = y < h - 1 ? idx + w : idx;
          var lf = x > 0 ? idx - 1 : idx, rt = x < w - 1 ? idx + 1 : idx;
          var blur = (v * 4 + gray[lf] + gray[rt] + gray[up] + gray[dn]) / 8;
          v = v + (v - blur) * amount;
        }
        out[idx] = clamp(((v - lo) / span) * 255, 0, 255);
      }
    }
    return out;
  }

  function toCanvasGray(gray, w, h) {
    var cv = makeCanvas(w, h), ctx = cv.getContext('2d');
    var id = ctx.createImageData(w, h);
    for (var i = 0; i < gray.length; i++) {
      var v = clamp(gray[i] | 0, 0, 255);
      id.data[i * 4] = id.data[i * 4 + 1] = id.data[i * 4 + 2] = v;
      id.data[i * 4 + 3] = 255;
    }
    ctx.putImageData(id, 0, 0);
    return cv;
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

  /* ---------------------------------------------------------- 质量评估 */
  function bimodality(gray) {
    var hist = new Float64Array(256), total = 0, i;
    for (i = 0; i < gray.length; i++) { hist[clamp(gray[i] | 0, 0, 255)]++; total++; }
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
    if (Math.abs(angle) > 12) issues.push('倾斜 ' + Math.abs(angle).toFixed(1) + '°，已按主方向矫正');
    if (!issues.length) issues.push('画质良好，无需特殊处理');

    var grade = score >= 0.70 ? 'A' : score >= 0.48 ? 'B' : 'C';
    return {
      score: score,
      grade: grade,
      grade_name: grade === 'A' ? '清晰档' : grade === 'B' ? '一般档' : '恶劣档',
      tilt_deg: Math.round(Math.abs(angle) * 10) / 10,
      plate_height: Math.round(h),
      issues: issues,
      breakdown: { sharpness: sharpness, brightness: brightness, plausibility: plaus, tilt: tilt },
      raw: { laplacian_var: Math.round(lap), mean_luma: Math.round(mean) }
    };
  }

  /* ---------------------------------------------------------- 墨迹清洗 */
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

  /* 清洗墨迹：边框、铆钉、噪点、外部背景都干掉，只留字符块。
     宽高比按旋转矩形裁出来的牌面固定，阈值比 v2 稍宽一点以保留汉字部件。 */
  function cleanInk(bin, w, h) {
    var lab = labelIds(bin, w, h);
    var keep = new Uint8Array(lab.comps.length);
    var maxArea = w * h * 0.46;
    var minArea = Math.max(6, w * h * 0.0009);
    lab.comps.forEach(function (c) {
      var touchTop = c.y0 <= 1, touchBottom = c.y1 >= h - 2;
      var touchLeft = c.x0 <= 1, touchRight = c.x1 >= w - 2;
      /* 横贯整幅的上下边框 */
      if (c.w > w * 0.60 && c.h < h * 0.26) return;
      if (c.h > h * 0.92 && c.w > w * 0.50) return;
      if (c.area > maxArea) return;
      if (c.area < minArea) return;
      if (c.h < h * 0.20) return;
      if ((touchLeft || touchRight) && c.w < w * 0.045 && c.h > h * 0.7) return;
      /* 贴着左右边、又窄又高的竖框条 */
      if ((touchLeft || touchRight) && c.w < w * 0.06 && c.h > h * 0.85) return;
      keep[c.id] = 1;
    });
    var out = new Uint8Array(w * h);
    var any = 0;
    for (var i = 0; i < w * h; i++) {
      var id = lab.ids[i];
      if (id >= 0 && keep[id]) { out[i] = 1; any++; }
    }
    if (any < w * h * 0.012) return null;
    return out;
  }

  /* 切掉文字带以外的行（上下边框、保险杠边缘） */
  function trimRows(bin, w, h) {
    var cnt = new Array(h), mx = 0;
    for (var y = 0; y < h; y++) {
      var c = 0;
      for (var x = 0; x < w; x++) if (bin[y * w + x]) c++;
      cnt[y] = c;
      if (c > mx) mx = c;
    }
    if (mx <= 0) return bin;
    var thr = mx * 0.28;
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
    var pad = Math.max(2, Math.round(h * 0.04));
    var top = Math.max(0, bestA - pad), bot = Math.min(h - 1, bestB + pad);
    if (top === 0 && bot === h - 1) return bin;
    var out = new Uint8Array(w * h);
    for (var y2 = top; y2 <= bot; y2++) {
      for (var x2 = 0; x2 < w; x2++) out[y2 * w + x2] = bin[y2 * w + x2];
    }
    return out;
  }

  /* 切掉左右两侧的竖边框：只在外侧 6% 宽度内动手 */
  function trimCols(bin, w, h) {
    var cnt = new Array(w), mx = 0;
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
    var thr = Math.max(mx * 0.55, bandH * 0.66);
    var lim = Math.max(3, Math.round(w * 0.06));
    var xl = 0;
    while (xl < lim && cnt[xl] >= thr) xl++;
    var xr = w - 1;
    while (xr > w - 1 - lim && cnt[xr] >= thr) xr--;
    if (xl === 0 && xr === w - 1) return bin;
    var out = new Uint8Array(bin.length);
    out.set(bin);
    for (var x3 = 0; x3 < xl; x3++) for (var y3 = 0; y3 < h; y3++) out[y3 * w + x3] = 0;
    for (var x4 = xr + 1; x4 < w; x4++) for (var y4 = 0; y4 < h; y4++) out[y4 * w + x4] = 0;
    return out;
  }

  /* ---------------------------------------------------------- 切分
     投影找连续墨迹段 → 滤掉间隔符/铆钉 → 把段数修正到目标位数。
     多了先粘「汉字被拆开的偏旁」再合最窄的合法缝；少了劈最宽的一段。 */
  function segment(bin, w, h, nTarget) {
    var proj = new Float32Array(w);
    for (var x = 0; x < w; x++) {
      var c = 0;
      for (var y = 0; y < h; y++) if (bin[y * w + x]) c++;
      proj[x] = c;
    }
    var sm = new Float32Array(w);
    for (var i = 0; i < w; i++) {
      var a = proj[Math.max(0, i - 1)], b = proj[i], d = proj[Math.min(w - 1, i + 1)];
      sm[i] = (a + 2 * b + d) / 4;
    }
    var mx = 0;
    for (var m = 0; m < w; m++) if (sm[m] > mx) mx = sm[m];
    if (mx <= 0) return [];

    var thr = Math.max(1.5, mx * 0.09, h * 0.022);
    var runs = [], inRun = false, st = 0;
    for (var k = 0; k < w; k++) {
      if (sm[k] > thr) { if (!inRun) { inRun = true; st = k; } }
      else if (inRun) { inRun = false; runs.push([st, k - 1]); }
    }
    if (inRun) runs.push([st, w - 1]);
    if (!runs.length) return [];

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
    /* 高度不到中位数 60% 的：间隔符、铆钉、角标小字 */
    runs = runs.filter(function (r) {
      return r.v >= medV * 0.60 && r.wd >= Math.max(2, medV * 0.08);
    });
    if (!runs.length) return [];

    /* 同一字符被断成两块的（'0' 上下断开、偏旁分离）：极小缝先粘回去 */
    var glued = [runs[0]];
    for (var q = 1; q < runs.length; q++) {
      var prev = glued[glued.length - 1];
      if (runs[q][0] - prev[1] - 1 <= Math.max(1, medV * 0.055)) prev[1] = runs[q][1];
      else glued.push(runs[q]);
    }
    runs = glued;

    var cw = medV * 0.50;
    var n = nTarget || 7;
    var guard = 0;

    while (runs.length > n && guard++ < 20) {
      var bi = -1, bg = Infinity;
      for (var q2 = 1; q2 < runs.length; q2++) {
        var gap = runs[q2][0] - runs[q2 - 1][1] - 1;
        var wid = runs[q2][1] - runs[q2 - 1][0] + 1;
        if (wid > cw * 1.45) continue;   /* 合起来超过两个字宽，说明是两个真字符 */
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
      if (r1 - r0 < cw * 1.25) break;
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

    return runs.slice(0, 10);
  }

  /* 从竖带里只取「这个字符」的像素：按连通域面积筛掉间隔符、边框、反光噪点 */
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
      /* 汉字部件大小差异大（如「皖」的白 vs 完），门槛放到 5.5% 面积，避免把偏旁削掉 */
      if (c.area < maxA * 0.055 && c.h < maxH * 0.30) return;
      if (c.w < cw * 0.14 && c.h > h * 0.80) return;   /* 贴着整条竖带高的细条是边框 */
      if (c.area < cw * h * 0.004) return;              /* 孤立噪点 */
      keep[c.id] = 1;
    });
    var out = new Uint8Array(cw * h), any = 0;
    for (var i = 0; i < cw * h; i++) {
      var id = lab.ids[i];
      if (id >= 0 && keep[id]) { out[i] = 1; any++; }
    }
    return any ? out : sub;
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

  /* ---------------------------------------------------------- 模板库
     优先读取 templates.js 里预烘焙的模板（同一套字形，所有设备一致）；
     没带这个文件时退回运行时用系统字体现渲染。 */
  var TEMPLATE = { grid: null, map: {}, prov: {}, source: 'runtime' };
  var GW = 16, GH = 32, CW = 8, CH = 16;
  var PGW = 20, PGH = 40;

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

  /* 把任意尺寸的字形采样成 gw×gh 的特征网格（灰度 0..1） */
  function gridFeature(getter, bw, bh, gw, gh) {
    var f = new Float32Array(gw * gh);
    for (var y = 0; y < gh; y++) {
      for (var x = 0; x < gw; x++) {
        var x0 = Math.floor(x * bw / gw), x1 = Math.max(x0 + 1, Math.floor((x + 1) * bw / gw));
        var y0 = Math.floor(y * bh / gh), y1 = Math.max(y0 + 1, Math.floor((y + 1) * bh / gh));
        var s = 0, n = 0;
        for (var yy = y0; yy < y1 && yy < bh; yy++) {
          for (var xx = x0; xx < x1 && xx < bw; xx++) { s += getter(xx, yy); n++; }
        }
        f[y * gw + x] = n ? s / n : 0;
      }
    }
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

  /* Pearson 相关（必须去均值）：二值图的格子密度全为正数，余弦相似度区分不开 */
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

  function charFeature(bin, w, h, boxCrop) {
    var box = boxCrop || inkBox(bin, w, h);
    if (!box) return null;
    return buildFeature(function (x, y) {
      return bin[(box.y0 + y) * w + (box.x0 + x)] ? 1 : 0;
    }, box.w, box.h);
  }

  function b64ToBytes(b64) {
    var bin = atob(b64), n = bin.length, out = new Uint8Array(n);
    for (var i = 0; i < n; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  function bytesToB64(bytes) {
    var s = '', CHUNK = 0x8000;
    for (var i = 0; i < bytes.length; i += CHUNK) {
      s += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK));
    }
    return btoa(s);
  }

  function loadBakedTemplates() {
    var t = root.HYJJ_TEMPLATES;
    if (!t || !t.g || !t.p) return false;
    Object.keys(t.g).forEach(function (ch) {
      var list = [];
      t.g[ch].forEach(function (item) {
        var bytes = b64ToBytes(item.b), f = new Float32Array(bytes.length);
        for (var i = 0; i < bytes.length; i++) f[i] = bytes[i] / 255;
        var pr = profiles(f, GW, GH);
        list.push({
          grid: f, soft: blurGrid(f, GW, GH),
          coarse: gridFeature(function (x, y) { return f[y * GW + x]; }, GW, GH, CW, CH),
          row: pr.row, col: pr.col, ar: item.ar
        });
      });
      if (list.length) TEMPLATE.map[ch] = list;
    });
    Object.keys(t.p).forEach(function (ch) {
      var list = [];
      t.p[ch].forEach(function (item) {
        var bytes = b64ToBytes(item.b), f = new Float32Array(bytes.length);
        for (var i = 0; i < bytes.length; i++) f[i] = bytes[i] / 255;
        list.push({ grid: f, ar: item.ar });
      });
      list.forEach(function (t) {
        t.soft = blurGrid(t.grid, PGW, PGH);
        var pr = profiles(t.grid, PGW, PGH);
        t.row = pr.row; t.col = pr.col;
      });
      if (list.length) TEMPLATE.prov[ch] = list;
    });
    TEMPLATE.source = 'baked';
    return true;
  }

  function renderRuntimeTemplates() {
    var chars = (POS0 + ALNUM + SUFFIX).split('').filter(function (c, i, arr) { return arr.indexOf(c) === i; });
    var cv = makeCanvas(96, 96);
    var ctx = cv.getContext('2d');
    var fonts = [
      'bold 68px "SimHei","Microsoft YaHei","PingFang SC","Heiti SC",sans-serif',
      '68px "Microsoft YaHei","PingFang SC","Noto Sans CJK SC",sans-serif'
    ];
    chars.forEach(function (ch) {
      var list = [];
      fonts.forEach(function (font) {
        ctx.clearRect(0, 0, 96, 96);
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, 96, 96);
        ctx.fillStyle = '#000';
        ctx.save();
        ctx.translate(48, 50);
        ctx.scale(1.0, 1);    /* 字母数字保持字体原比例（实测比强行压扁更稳） */
        ctx.font = font;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(ch, 0, 0);
        ctx.restore();
        var img = ctx.getImageData(0, 0, 96, 96);
        var bin = new Uint8Array(96 * 96);
        for (var i = 0, p = 0; i < bin.length; i++, p += 4) {
          bin[i] = img.data[p] < 120 ? 1 : 0;
        }
        var box = inkBox(bin, 96, 96);
        if (!box || box.w < 3 || box.h < 6) return;
        list.push(buildFeature(function (x, y) {
          return bin[(box.y0 + y) * 96 + (box.x0 + x)];
        }, box.w, box.h));
      });
      if (list.length) TEMPLATE.map[ch] = list;
    });
    var cvP = makeCanvas(160, 160);
    var ctxP = cvP.getContext('2d');
    POS0.split('').forEach(function (ch) {
      var list = [];
      fonts.forEach(function (font) {
        var fp = font.replace('68px', '132px');
        ctxP.fillStyle = '#000';
        ctxP.fillRect(0, 0, 160, 160);
        ctxP.fillStyle = '#fff';
        ctxP.save();
        ctxP.translate(80, 82);
        ctxP.scale(0.56, 1);  /* 省份汉字同样被压扁：约 45×90mm，正常字体接近方形，横向压到 0.56 */
        ctxP.font = fp;
        ctxP.textAlign = 'center';
        ctxP.textBaseline = 'middle';
        ctxP.fillText(ch, 0, 0);
        ctxP.restore();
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
        var pgrid = gridFeature(function (x, y) {
          return img.data[((y0 + y) * 160 + (x0 + x)) * 4] / 255;
        }, bw, bh, PGW, PGH);
        var ppr = profiles(pgrid, PGW, PGH);
        list.push({ grid: pgrid, soft: blurGrid(pgrid, PGW, PGH), row: ppr.row, col: ppr.col, ar: bw / bh });
      });
      if (list.length) TEMPLATE.prov[ch] = list;
    });
    TEMPLATE.source = 'runtime';
  }

  function buildTemplates() {
    if (TEMPLATE.grid) return TEMPLATE;
    TEMPLATE.grid = true;
    if (!loadBakedTemplates()) renderRuntimeTemplates();
    return TEMPLATE;
  }

  /* 省份字灰度特征：紧包围盒 + 按「字内 / 字外」均值归一化，蓝牌白字和白牌黑字同一极性 */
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
    var ppr = profiles(f, PGW, PGH);
    return { grid: f, soft: blurGrid(f, PGW, PGH), row: ppr.row, col: ppr.col, ar: bw / bh2 };
  }

  function matchProvince(feat, allowed) {
    var best = null, second = null;
    for (var i = 0; i < allowed.length; i++) {
      var vs = TEMPLATE.prov[allowed[i]];
      if (!vs) continue;
      var sim = -2;
      for (var v = 0; v < vs.length; v++) {
        var t = vs[v];
        var sc2 = 0.42 * corr(feat.grid, t.grid)
          + 0.40 * corr(feat.soft, t.soft)
          + 0.09 * corr(feat.row, t.row)
          + 0.09 * corr(feat.col, t.col)
          - Math.min(0.22, Math.abs(Math.log((feat.ar + 1e-3) / (t.ar + 1e-3))) * 0.10);
        if (sc2 > sim) sim = sc2;
      }
      if (!best || sim > best.sim) { second = best; best = { ch: allowed[i], sim: sim }; }
      else if (!second || sim > second.sim) { second = { ch: allowed[i], sim: sim }; }
    }
    if (!best) return null;
    return {
      ch: best.ch, sim: best.sim, margin: best.sim - (second ? second.sim : 0),
      second: second ? second.ch : null, secondSim: second ? second.sim : 0
    };
  }

  function matchChar(feat, allowed) {
    var best = null, second = null, third = null;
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
        s -= Math.min(0.20, Math.abs(Math.log((feat.ar + 1e-3) / (t.ar + 1e-3))) * 0.10);
        if (s > sim) sim = s;
      }
      var cand = { ch: allowed[i], sim: sim };
      if (!best || sim > best.sim) { third = second; second = best; best = cand; }
      else if (!second || sim > second.sim) { third = second; second = cand; }
      else if (!third || sim > third.sim) { third = cand; }
    }
    if (!best) return { ch: '?', sim: 0, margin: 0, alts: [] };
    var alts = [];
    if (best) alts.push({ ch: best.ch, sim: best.sim });
    if (second) alts.push({ ch: second.ch, sim: second.sim });
    if (third) alts.push({ ch: third.ch, sim: third.sim });
    return { ch: best.ch, sim: best.sim, margin: best.sim - (second ? second.sim : 0), alts: alts };
  }

  /* ---------------------------------------------------------- 版式校验 */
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
        : (n === 7 && i === n - 1 && text.indexOf('学') >= 0) ? (ALNUM + SUFFIX) : POSN;
      if (set.indexOf(chars[i]) >= 0) continue;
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

  /* ---------------------------------------------------------- 倾角精修
     主轴角可能被颜色块的毛边带偏 1~3°；用「垂直投影锐度」在小角度范围里
     再搜一次：字列越正，列投影的峰谷差越大，Σ(p[x]-p[x-1])² 越大。 */
  /* 倾角精修：按「列投影锐度」在小角度范围里搜峰值 */
  function refineAngle(img, w, h, cand, kind) {
    if (root.HYJJ_NO_REFINE) return 0;
    var ar = clamp(cand.L / cand.H, 2.45, 3.85);
    var oH = 56, oW = Math.round(oH * ar);
    function sharpAt(da) {
      var cv = warpRect(img, w, h, cand.cx, cand.cy, cand.L, cand.H, cand.ang + rad(da), oW, oH, 1.035, 1.10);
      var id = cv.getContext('2d').getImageData(0, 0, oW, oH);
      var g = channelOf(id.data, oW, oH, kind === 'edge' ? 'gray' : kind);
      var thr = otsu(g), light;
      if (kind === 'edge' || kind === 'white') {
        var c0 = 0;
        for (var k = 0; k < g.length; k++) if (g[k] > thr) c0++;
        light = c0 / g.length < 0.5;
      } else light = inkIsLight(kind);
      var bin = makeBin(g, thr, light);
      /* 只在字符所在横带里投影，避开保险杠/车身亮边垫高列投影 */
      var rp = new Float32Array(oH);
      for (var yy = 0; yy < oH; yy++) {
        var rc = 0;
        for (var xx = 0; xx < oW; xx++) if (bin[yy * oW + xx]) rc++;
        rp[yy] = rc;
      }
      var yLo = 0, yHi = oH - 1, bRun = 0, runS = -1, cur = 0;
      for (var yr = 0; yr <= oH; yr++) {
        var ok = yr < oH && rp[yr] >= oW * 0.03 && rp[yr] <= oW * 0.72;
        if (ok) { if (cur === 0) cur = yr; if (yr - cur + 1 > bRun) { bRun = yr - cur + 1; runS = cur; } }
        else cur = 0;
      }
      if (runS >= 0 && bRun >= 6) { yLo = runS; yHi = runS + bRun - 1; }
      var proj = new Float32Array(oW);
      for (var x = 0; x < oW; x++) {
        var cc = 0;
        for (var y = yLo; y <= yHi; y++) if (bin[y * oW + x]) cc++;
        proj[x] = cc;
      }
      var mx = 0;
      for (var m = 0; m < oW; m++) if (proj[m] > mx) mx = proj[m];
      if (mx <= 0) return 0;
      var s = 0;
      for (var i = 1; i < oW; i++) { var d = proj[i] - proj[i - 1]; s += d * d; }
      var occ = 0;
      for (var j = 0; j < oW; j++) if (proj[j] > mx * 0.12) occ++;
      return s * (occ / oW);
    }
    var bestDa = 0, bestS = sharpAt(0);
    for (var da = -12; da <= 12.01; da += 3) {
      var v = sharpAt(da);
      if (v > bestS) { bestS = v; bestDa = da; }
    }
    for (var db = bestDa - 2; db <= bestDa + 2.01; db += 1) {
      var v2 = sharpAt(db);
      if (v2 > bestS) { bestS = v2; bestDa = db; }
    }
    return bestDa;
  }

  /* ---------------------------------------------------------- 单牌识别 */
  function runTrials(wrapped, kind, sc, wgray) {
    var ww = wrapped.width, wh = wrapped.height;
    var ctx = wrapped.getContext('2d');
    var wdata = ctx.getImageData(0, 0, ww, wh);
    var chan = channelOf(wdata.data, ww, wh, kind);
    var gray = toGray(wdata, ww, wh);
    var variants = clamp(sc.variants, 2, 4);
    var light;
    if (kind === 'blue') light = true;
    else if (kind === 'yellow' || kind === 'green') light = false;
    else {
      /* 边缘/白牌候选：浅色字（蓝牌被边缘兜底框住）和深色字（黄牌/白牌）都可能，按少数类自动判极性 */
      var th0 = otsu(gray), hi0 = 0;
      for (var ii = 0; ii < gray.length; ii++) if (gray[ii] > th0) hi0++;
      light = hi0 / gray.length < 0.5;
    }

    var binList = [];
    binList.push({ name: 'chan-otsu', bin: makeBin(chan, otsu(chan), light) });
    binList.push({ name: 'gray-otsu', bin: makeBin(gray, otsu(gray), light) });
    if (variants >= 3) {
      var enh = enhanceChannel(chan, ww, wh, sc.sharpen);
      binList.push({ name: 'chan-enh', bin: makeBin(enh, otsu(enh), light) });
      if (variants >= 4) {
        var enh2 = enhanceChannel(gray, ww, wh, sc.sharpen * 0.8);
        binList.push({ name: 'adapt-enh', bin: adaptiveBin(enh2, ww, wh, light, light ? 0.94 : 1.06) });
      }
    }

    var hyps = [];
    binList.forEach(function (h) {
      var cleaned = cleanInk(h.bin, ww, wh);
      if (!cleaned) return;
      cleaned = trimCols(trimRows(cleaned, ww, wh), ww, wh);
      hyps.push({ bin: cleaned, name: h.name });
    });

    var trials = [];
    hyps.forEach(function (h) {
      [7, 8].forEach(function (n) {
        var sg = segment(h.bin, ww, wh, n);
        if (!sg.length) return;
        var cs2 = [], pos = 0;
        sg.forEach(function (r) {
          var cw = r[1] - r[0] + 1;
          var set = pos === 0 ? POS0 : pos === 1 ? POS1 : POSN;
          var m = { ch: '?', sim: 0, margin: 0, alts: [] };
          if (cw >= 2) {
            var sub = charBlock(h.bin, ww, wh, r[0], r[1]);
            var feat = charFeature(sub, cw, wh);
            if (feat) m = matchChar(feat, set);
            if (pos === 0 && feat) {
              var gf = provinceFeature(wgray, ww, sub, cw, wh, r[0]);
              if (gf) {
                var mg = matchProvince(gf, POS0);
                if (mg) {
                  var altsP = [{ ch: mg.ch, sim: mg.sim }];
                  if (mg.second) altsP.push({ ch: mg.second, sim: mg.secondSim });
                  if (m.alts) m.alts.forEach(function (a) { if (a.ch !== mg.ch && altsP.length < 3) altsP.push(a); });
                  m = { ch: mg.ch, sim: 0.45 * m.sim + 0.55 * mg.sim, margin: mg.margin, alts: altsP };
                }
              }
            }
          }
          cs2.push({ char: m.ch, sim: m.sim, margin: m.margin, alts: m.alts || [], box: [r[0], r[1]], x: (r[0] + cw / 2) / ww });
          pos++;
        });
        if (cs2.length < 4) return;
        var rt = cs2.map(function (c) { return c.char; }).join('');
        var fm = checkFormat(rt);
        var ms = cs2.reduce(function (a, c) { return a + c.sim; }, 0) / cs2.length;
        var mm = cs2.reduce(function (a, c) { return a + Math.min(0.35, c.margin); }, 0) / cs2.length;
        var ws = sg.map(function (r) { return r[1] - r[0] + 1; }).sort(function (a, b) { return a - b; });
        var medW = ws[Math.floor(ws.length / 2)] || 1;
        var narrow = 0;
        sg.forEach(function (r) { if (r[1] - r[0] + 1 < medW * 0.60) narrow++; });

        var total = 0.46 * ms + 0.14 * (mm / 0.35) + 0.30 * fm.format_score
          + 0.10 * clamp(charScoreOf(sg, wh), 0, 1)
          - 0.13 * narrow
          + (n === 7 ? 0.03 : 0);
        if (cs2.length !== n) total -= 0.32;
        trials.push({ hyp: h, segs: sg, chars: cs2, rawText: rt, fmt: fm, n: n, total: total });
      });
    });
    trials.sort(function (a, b) { return b.total - a.total; });
    return { trials: trials, hyps: hyps };
  }

  function readPlate(img, w, h, cand, sc, timings) {
    var tDet = now();
    var da = refineAngle(img, w, h, cand, cand.kind);
    var ang = cand.ang + rad(da);
    var arOut = clamp(cand.L / cand.H, 2.45, 3.85);
    var oH = 96, oW = Math.round(oH * arOut);
    var warpedCv = warpRect(img, w, h, cand.cx, cand.cy, cand.L, cand.H, ang, oW, oH, 1.035, 1.10);
    timings.rectify += now() - tDet;

    var ww = oW, wh = oH;
    var wctx = warpedCv.getContext('2d');
    var wdata = wctx.getImageData(0, 0, ww, wh);
    var wgray = toGray(wdata, ww, wh);

    var tQ = now();
    var quality = assess(wgray, ww, wh, deg(ang));
    quality.purity = +bimodality(wgray).toFixed(3);
    timings.quality += now() - tQ;

    var tE = now();
    var enhGray = enhanceChannel(wgray, ww, wh, sc.sharpen);
    var enhancedCv = toCanvasGray(enhGray, ww, wh);
    timings.enhance += now() - tE;

    var tR = now();
    /* 侧翻接近 90° 的候选可能上下颠倒：正反各试一次，取整牌吻合度高者 */
    var flips = Math.abs(deg(ang)) > 55 ? [0, 180] : [0];
    var bestPack = null;
    flips.forEach(function (flip) {
      var cv = warpedCv;
      if (flip) {
        cv = makeCanvas(ww, wh);
        var c2 = cv.getContext('2d');
        c2.translate(ww, wh);
        c2.rotate(Math.PI);
        c2.drawImage(warpedCv, 0, 0);
      }
      var pack = runTrials(cv, cand.kind, sc, wgray);
      if (pack.trials.length && (!bestPack || !bestPack.trials.length || pack.trials[0].total > bestPack.trials[0].total)) {
        bestPack = pack; bestPack.flip = flip;
      }
      if (!bestPack) { bestPack = pack; bestPack.flip = flip; }
    });
    /* 非翻转路径若整牌得分很低，再给 180° 一次机会 */
    if (flips.length === 1 && bestPack && bestPack.trials.length && bestPack.trials[0].total < 0.52) {
      var cvF = makeCanvas(ww, wh), cf = cvF.getContext('2d');
      cf.translate(ww, wh); cf.rotate(Math.PI); cf.drawImage(warpedCv, 0, 0);
      var packF = runTrials(cvF, cand.kind, sc, wgray);
      /* 翻面必须有像样的整牌得分才采纳，否则只是把噪声倒过来读出一串乱码 */
      if (packF.trials.length && packF.trials[0].total >= 0.42 && packF.trials[0].total > bestPack.trials[0].total + 0.08) {
        bestPack = packF; bestPack.flip = 180;
      }
    }

    var T = bestPack && bestPack.trials[0];
    var hyps = bestPack ? bestPack.hyps : [];
    if (!T) {
      timings.recognize += now() - tR;
      return {
        text: '', raw_text: '', conf: 0.05, detection: detected0(cand, ang, quality),
        quality: quality, format: { text: '', raw_text: '', plate_type: 'unknown', type_name: '—', valid: false, format_score: 0, corrections: [], violations: [{ code: 'no_seg', msg: '切分失败' }] },
        recog: { text: '', chars: [], conf_mean: 0, conf_min: 0, conf: 0.05, variant: '-', tried: hyps.length, layout: 0, flip: 0 },
        warped: warpedCv.toDataURL('image/jpeg', 0.84),
        enhanced: enhancedCv.toDataURL('image/jpeg', 0.84), binary: '',
        plate_score: 0, _warped: null, _bin: null
      };
    }

    var chosen = T.hyp;
    var segs = T.segs;
    var chars = T.chars;
    var rawText = T.rawText;
    var fmt = T.fmt;

    /* 翻转判定：若最终是颠倒的，把字符序列倒回来 */
    if (bestPack.flip === 180) {
      chars = chars.slice().reverse();
      rawText = rawText.split('').reverse().join('');
      fmt = checkFormat(rawText);
      segs = segs.map(function (r) { return [ww - 1 - r[1], ww - 1 - r[0]]; }).sort(function (a, b) { return a[0] - b[0]; });
      chars.forEach(function (c) { c.x = 1 - c.x; });
    }

    chars.forEach(function (c) {
      var p = clamp(0.12 + (c.sim - 0.22) * 1.55, 0.02, 0.995);
      c.prob = p * (0.64 + 0.36 * clamp(c.margin / 0.10, 0, 1));
      c.box = c.box || [0, 0];
    });

    if (fmt.text.length === chars.length) {
      for (var i2 = 0; i2 < chars.length; i2++) chars[i2].char = fmt.text.charAt(i2);
    }

    var probs = chars.map(function (c) { return c.prob; });
    var confMean = probs.length ? probs.reduce(function (a, b) { return a + b; }, 0) / probs.length : 0;
    var confMin = probs.length ? Math.min.apply(null, probs) : 0;
    timings.recognize += now() - tR;

    var segQ = clamp(charScoreOf(segs, wh), 0, 1);
    var detConf = clamp(cand.score * 1.12, 0, 0.99);
    var conf = 0.26 * detConf + 0.46 * confMean + 0.16 * fmt.format_score + 0.12 * segQ
      + 0.06 * clamp(quality.purity || 0.5, 0, 1);
    if (chars.length < 6) conf *= 0.55;
    conf = clamp(conf, 0, 0.995);

    var detected = detected0(cand, ang, quality);
    return {
      text: fmt.text,
      raw_text: rawText,
      conf: conf,
      detection: detected,
      quality: quality,
      format: fmt,
      recog: {
        text: fmt.text, conf_mean: confMean, conf_min: confMin, conf: conf,
        chars: chars, variant: chosen.name + '/' + cand.kind, tried: hyps.length,
        layout: T.n, flip: bestPack.flip || 0
      },
      warped: warpedCv.toDataURL('image/jpeg', 0.84),
      enhanced: enhancedCv.toDataURL('image/jpeg', 0.84),
      binary: binToCanvas(chosen.bin, ww, wh).toDataURL('image/png'),
      plate_score: T.total,
      _warped: { canvas: warpedCv, width: ww, height: wh },
      _bin: chosen.bin
    };
  }

  /* 检测结果 → 对外的 detection 结构：四角点用旋转矩形算，叠框能贴合斜车牌 */
  function detected0(cand, ang, quality) {
    var c = Math.cos(ang), s = Math.sin(ang);
    var hl = cand.L / 2, hh = cand.H / 2;
    function corner(u, v) { return [cand.cx + u * c - v * s, cand.cy + u * s + v * c]; }
    var quad = [corner(-hl, -hh), corner(hl, -hh), corner(hl, hh), corner(-hl, hh)];
    var xs = quad.map(function (p) { return p[0]; }), ys = quad.map(function (p) { return p[1]; });
    var x0 = Math.min.apply(null, xs), y0 = Math.min.apply(null, ys);
    return {
      quad: quad,
      bbox: [x0, y0, Math.max.apply(null, xs) - x0, Math.max.apply(null, ys) - y0],
      score: clamp(cand.score * 1.12, 0, 0.99),
      source: cand.source,
      refined: true,
      height: Math.round(cand.H),
      angle: +deg(ang).toFixed(1)
    };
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
      var tx = q.reduce(function (a, pt) { return Math.min(a, pt[0]); }, 1e9);
      var ty = q.reduce(function (a, pt) { return Math.min(a, pt[1]); }, 1e9);
      var lx = clamp(tx, 0, w - tw), ly = Math.max(0, ty - 24);
      ctx.fillStyle = 'rgba(6,13,20,.82)';
      ctx.fillRect(lx, ly, tw, 20);
      ctx.fillStyle = color;
      ctx.fillText(label, lx + 5, ly + 15);
      if (i === 0) {
        ctx.fillStyle = 'rgba(6,13,20,.5)';
        ctx.fillRect(lx, ly, tw, 20);
        ctx.fillStyle = color;
        ctx.fillText(label, lx + 5, ly + 15);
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
    /* 上限 1600 长边：比 v2 宽一点，远处小车牌少丢细节，又不至于拖垮手机 */
    var cap = 1600;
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
      det.cands.forEach(function (c) {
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
            : '颜色先验未命中，可换到「手持抓拍」场景放宽底色与角度限制再试'),
        threshold: sc.conf_threshold,
        detection: { quad: [], bbox: [0, 0, 0, 0], score: 0, source: 'none', refined: false, height: 0, angle: 0 },
        quality: null, format: { text: '', raw_text: '', plate_type: 'unknown', type_name: '—', valid: false, format_score: 0, corrections: [], violations: [] },
        recog: { text: '', conf_mean: 0, conf_min: 0, conf: 0, chars: [], variant: '—', tried: 0, layout: 0, flip: 0 },
        warped: '', enhanced: '', binary: '', plate_score: 0
      };
    }

    var overlay = drawOverlay(cv, w, h, plates.filter(function (p) { return p.detection.quad.length; }));
    timings.total = now() - t0;

    return {
      ok: true,
      engine: 'browser-v3',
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
      timings: timings,
      template_source: TEMPLATE.source
    };
  }

  /* ---------------------------------------------------------- 自测基准
     真值已与样例图逐张核对：rotate 图上是皖A·A831X，green 图上是皖A·F07000；
     fn 为「无前牌」负样本，不参与字准率统计。 */
  var GT = {
    'base.jpg': '皖AN6085',
    'blur.jpg': '皖AX186J',
    'challenge.jpg': '皖ANRQ10',
    'db.jpg': '赣D15M48',
    'fn.jpg': '',
    'green.jpg': '皖AF07000',
    'rotate.jpg': '皖AA831X',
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
      colorMask: colorMask, labelComps: labelComps, orientedBox: orientedBox, detect: detect,
      warpRect: warpRect, refineAngle: refineAngle, segment: segment, readPlate: readPlate,
      otsu: otsu, makeBin: makeBin, charScoreOf: charScoreOf, cleanInk: cleanInk, labelIds: labelIds,
      binToCanvas: binToCanvas, toGray: toGray, enhanceChannel: enhanceChannel,
      adaptiveBin: adaptiveBin, charBlock: charBlock, bimodality: bimodality,
      provinceFeature: provinceFeature, matchProvince: matchProvince, trimRows: trimRows, trimCols: trimCols,
      templates: function () { return TEMPLATE; }, charFeature: charFeature, matchChar: matchChar,
      runTrials: runTrials, checkFormat: checkFormat,
      scanPlate: function (src, scKey) {
        var sc = SCENARIOS[scKey] || SCENARIOS.parking;
        var natW = src.naturalWidth || src.width, natH = src.naturalHeight || src.height;
        var scale = Math.min(1, 1600 / Math.max(natW, natH));
        var w = Math.round(natW * scale), h = Math.round(natH * scale);
        var cv = makeCanvas(w, h);
        cv.getContext('2d').drawImage(src, 0, 0, w, h);
        var img = cv.getContext('2d').getImageData(0, 0, w, h);
        buildTemplates();
        return detect(img, w, h, sc);
      }
    },
    recognize: recognize,
    buildTemplates: buildTemplates,
    checkFormat: checkFormat,
    decide: decide,
    levenshtein: levenshtein,
    charAccuracy: charAccuracy,
    bytesToB64: bytesToB64,
    b64ToBytes: b64ToBytes,
    version: '3.0'
  };

  root.HYJJ_ENGINE = api;
})(window);
