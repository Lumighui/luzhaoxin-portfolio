/* 站点交互：工作台（回放 dev 逐图预测）+ 附录目录高亮。
   口径与 src/reject_eval.py 一致：放行顺序 D = 先放行一致的图、再按原图把握分从高到低；
   S = 按原图把握分从高到低；放行集错误率 = 放行集里原图整牌错的比例。
   所有计算只在浏览器内进行，不写回任何文件。 */
(function () {
  'use strict';
  var D = window.SITE_DATA;

  /* ---------------- 纯函数（可在 node 里单测） ---------------- */
  function pyRound(x) {            // 与 Python round() 一致：四舍六入五成双
    var f = Math.floor(x), d = x - f;
    if (d > 0.5) { return f + 1; }
    if (d < 0.5) { return f; }
    return (f % 2 === 0) ? f : f + 1;
  }

  function releaseOrder(items, rule) {
    var idx = items.map(function (_, i) { return i; });
    idx.sort(function (a, b) { return (items[b].s[0] - items[a].s[0]) || (a - b); });
    if (rule === 'D') {
      idx.sort(function (a, b) { return items[a].d - items[b].d; });   // 稳定排序：同键保持上一步顺序
    }
    return idx;
  }

  function riskAt(items, order, cov) {
    var k = Math.max(1, pyRound(cov * items.length)), err = 0;
    for (var i = 0; i < k; i++) { if (!items[order[i]].w[0]) { err++; } }
    return err / k;
  }

  function batchStats(items) {
    var n = items.length, dis = 0, A = 0, B = 0, C = 0, ok = 0;
    items.forEach(function (x) {
      if (x.d) { dis++; if (!x.w[0]) { A++; } else { B++; } }
      else if (!x.w[0]) { C++; } else { ok++; }
    });
    return {
      n: n, review: dis, released: n - dis, A: A, B: B, C: C, ok: ok,
      reviewRate: n ? dis / n : 0,
      releasedErr: (n - dis) ? C / (n - dis) : 0,
      baseErr: n ? (A + C) / n : 0
    };
  }

  function axis(max) {
    var steps = [0.2, 0.5, 1, 2, 2.5, 5, 10, 20, 25, 50], step = steps[steps.length - 1], n, i, j;
    for (i = 0; i < steps.length; i++) {
      n = Math.ceil(max / steps[i]);
      if (n <= 5) { step = steps[i]; break; }
    }
    n = Math.max(1, Math.ceil(max / step));
    var ticks = [];
    for (j = 0; j <= n; j++) { ticks.push(+(j * step).toFixed(4)); }
    return { max: n * step, ticks: ticks, step: step };
  }

  if (typeof window !== 'undefined') {
    window.SiteCalc = { pyRound: pyRound, releaseOrder: releaseOrder, riskAt: riskAt,
                        batchStats: batchStats, axis: axis };
  }
  if (typeof document === 'undefined' || !D) { return; }

  /* ---------------- 小工具 ---------------- */
  function $(s, r) { return (r || document).querySelector(s); }
  function $$(s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); }
  function esc(s) {
    return String(s).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }
  function pct(v, d) { return (v * 100).toFixed(d === undefined ? 2 : d) + '%'; }
  function pt(v) { return (v >= 0 ? '+' : '−') + Math.abs(v).toFixed(2) + 'pt'; }

  var SET_NAME = { snow_dev: '雪 dev', rain_dev: '真实雨 dev', synth_dev: '合成雨 dev' };
  var CAT_NAME = { A: 'A 分歧抓到', B: 'B 分歧冤枉', C: 'C 一致却错', OK: '一致且对' };
  var CAT_CLASS = { A: 'a', B: 'b', C: 'c', OK: 'ok' };
  var VIEW_KEYS = D.meta.views, VIEW_NAMES = D.meta.view_names;

  /* ---------------- 附录目录高亮 ---------------- */
  function initToc() {
    var toc = $('.apx-toc');
    if (!toc) { return; }
    var links = $$('a[href^="#"]', toc), secs = $$('.apx-sec');
    if (!links.length || !secs.length) { return; }
    /* 按滚动位置判定当前小节：固定头下沿以下的最后一节；滚到页面底部时取最后一节 */
    function mark() {
      var line = 120, cur = secs[0];
      secs.forEach(function (s) { if (s.getBoundingClientRect().top <= line) { cur = s; } });
      if (window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4) {
        cur = secs[secs.length - 1];
      }
      links.forEach(function (a) {
        a.classList.toggle('on', a.getAttribute('href') === '#' + cur.id);
      });
    }
    window.addEventListener('scroll', mark, { passive: true });
    window.addEventListener('resize', mark);
    if ('onscrollend' in window) { window.addEventListener('scrollend', mark); }
    links.forEach(function (a) {          // 锚点平滑滚动结束后再判定一次
      a.addEventListener('click', function () { setTimeout(mark, 400); setTimeout(mark, 1000); });
    });
    mark();
  }

  /* 图：风险-覆盖曲线 / 覆盖率 80% 柱状 */
  var COL = { D: '#141414', S: '#8f4208', R0: '#9c8f7c', other: '#a39c90' };
  function curveSVG(name) {
    var s = D.eval.compare_dev.sets[name], m = s.methods;
    var covs = [0.7, 0.8, 0.9, 0.95, 1.0], ser = { D: [], S: [], R0: [] };
    covs.forEach(function (c) {
      var k = c.toFixed(2);
      ser.D.push(m.D.curve[k] * 100); ser.S.push(m.S.curve[k] * 100); ser.R0.push(m.R0.curve[k] * 100);
    });
    var all = ser.D.concat(ser.S, ser.R0), ax = axis(Math.max.apply(null, all));
    var W = 640, H = 300, L = 52, R = 20, T = 50, B = 48;
    function X(c) { return L + (c - 0.68) / 0.34 * (W - L - R); }
    function Y(v) { return H - B - (v / ax.max) * (H - T - B); }
    var o = [];
    o.push('<svg viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="' +
      esc(SET_NAME[name] + ' 风险-覆盖曲线：规则 D、S、R0 在覆盖率 70% 到 100% 的放行集整牌错误率') +
      '" style="font-family:' + esc('IBM Plex Mono, Consolas, Microsoft YaHei, sans-serif') + '">');
    o.push('<text x="' + L + '" y="18" font-size="12.5" fill="#141414" font-weight="600">' +
      esc(SET_NAME[name] + '：风险-覆盖曲线（n = ' + s.n + ' 图 / ' + s.n_plates + ' 牌）') + '</text>');
    o.push('<text x="' + L + '" y="36" font-size="11" fill="#5e5d5b">覆盖率 80%：D ' +
      pct(m.D.at080) + ' · S ' + pct(m.S.at080) + ' · R0 ' + pct(m.R0.at080) + '</text>');
    ax.ticks.forEach(function (t) {
      o.push('<line x1="' + L + '" y1="' + Y(t).toFixed(1) + '" x2="' + (W - R) + '" y2="' + Y(t).toFixed(1) +
        '" stroke="#dedad2" stroke-width="1"/>');
      o.push('<text x="' + (L - 7) + '" y="' + (Y(t) + 3.5).toFixed(1) + '" text-anchor="end" font-size="10.5" fill="#5e5d5b">' +
        t + '%</text>');
    });
    o.push('<line x1="' + L + '" y1="' + (H - B) + '" x2="' + (W - R) + '" y2="' + (H - B) + '" stroke="#c9c4ba" stroke-width="1"/>');
    covs.forEach(function (c) {
      o.push('<text x="' + X(c).toFixed(1) + '" y="' + (H - B + 15) + '" text-anchor="middle" font-size="10.5" fill="#5e5d5b">' +
        Math.round(c * 100) + '</text>');
    });
    o.push('<text x="' + ((L + W - R) / 2).toFixed(1) + '" y="' + (H - 12) + '" text-anchor="middle" font-size="11" fill="#5e5d5b">覆盖率（%）= 100 − 复核率</text>');
    o.push('<text transform="translate(14,' + ((T + H - B) / 2).toFixed(1) + ') rotate(-90)" text-anchor="middle" font-size="11" fill="#5e5d5b">放行集整牌错误率（%）</text>');
    o.push('<line x1="' + X(0.8).toFixed(1) + '" y1="' + T + '" x2="' + X(0.8).toFixed(1) + '" y2="' + (H - B) +
      '" stroke="#c9c4ba" stroke-width="1" stroke-dasharray="3 3"/>');
    function poly(vals, color, dash, width) {
      var pts = vals.map(function (v, i) { return X(covs[i]).toFixed(1) + ',' + Y(v).toFixed(1); }).join(' ');
      return '<polyline points="' + pts + '" fill="none" stroke="' + color + '" stroke-width="' + width + '"' +
        (dash ? ' stroke-dasharray="' + dash + '"' : '') + '/>';
    }
    o.push(poly(ser.R0, COL.R0, '2 3', 1.8));
    o.push(poly(ser.S, COL.S, '6 4', 1.8));
    o.push(poly(ser.D, COL.D, '', 2.4));
    [['R0', ser.R0, COL.R0], ['S', ser.S, COL.S], ['D', ser.D, COL.D]].forEach(function (r) {
      o.push('<circle cx="' + X(0.8).toFixed(1) + '" cy="' + Y(r[1][1]).toFixed(1) + '" r="3.2" fill="#fff" stroke="' +
        r[2] + '" stroke-width="1.6"/>');
      o.push('<text x="' + (X(0.7) - 8).toFixed(1) + '" y="' + (Y(r[1][0]) + 4).toFixed(1) + '" text-anchor="end" font-size="11" font-weight="700" fill="' +
        (r[0] === 'D' ? COL.D : '#5e5d5b') + '">' + r[0] + '</text>');
    });
    o.push('</svg>');
    return o.join('');
  }

  function barSVG(name) {
    var s = D.eval.compare_dev.sets[name], m = s.methods;
    var order = [['D', '规则 D'], ['S', 'S 只看置信度'], ['R0', 'R0 随机复核'], ['arb', '多视角仲裁'],
                 ['v1_clahe', '单视角 CLAHE'], ['v4_med3_clahe', '单视角 中值3+CLAHE'], ['v5_pad4', '单视角 补边4px']];
    var vals = order.map(function (r) { return m[r[0]].at080 * 100; });
    var ax = axis(Math.max.apply(null, vals));
    var W = 640, L = 168, R = 62, T = 44, rowH = 30, H = T + order.length * rowH + 42;
    function X(v) { return L + (v / ax.max) * (W - L - R); }
    var o = [];
    o.push('<svg viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="' +
      esc(SET_NAME[name] + ' 覆盖率 80% 处各做法的放行集整牌错误率') +
      '" style="font-family:IBM Plex Mono, Consolas, Microsoft YaHei, sans-serif">');
    o.push('<text x="' + L + '" y="18" font-size="12.5" fill="#141414" font-weight="600">' +
      esc(SET_NAME[name] + '：覆盖率 80% 处的放行集整牌错误率') + '</text>');
    ax.ticks.forEach(function (t) {
      o.push('<line x1="' + X(t).toFixed(1) + '" y1="' + T + '" x2="' + X(t).toFixed(1) + '" y2="' + (H - 42) +
        '" stroke="#dedad2" stroke-width="1"/>');
      o.push('<text x="' + X(t).toFixed(1) + '" y="' + (H - 28) + '" text-anchor="middle" font-size="10.5" fill="#5e5d5b">' +
        t + '%</text>');
    });
    order.forEach(function (r, i) {
      var y = T + i * rowH, v = vals[i], color = r[0] === 'D' ? COL.D : (r[0] === 'S' ? COL.S : (r[0] === 'R0' ? COL.R0 : COL.other));
      o.push('<text x="' + (L - 10) + '" y="' + (y + 18) + '" text-anchor="end" font-size="11.5" fill="' +
        (r[0] === 'D' ? COL.D : '#5e5d5b') + '"' + (r[0] === 'D' ? ' font-weight="700"' : '') + '>' + esc(r[1]) + '</text>');
      o.push('<rect x="' + L + '" y="' + (y + 6) + '" width="' + Math.max(1, X(v) - L).toFixed(1) + '" height="16" fill="' + color + '" rx="1"/>');
      o.push('<text x="' + (X(v) + 6).toFixed(1) + '" y="' + (y + 18) + '" font-size="11.5" fill="#141414">' + v.toFixed(2) + '%</text>');
    });
    o.push('<line x1="' + L + '" y1="' + T + '" x2="' + L + '" y2="' + (H - 42) + '" stroke="#c9c4ba" stroke-width="1"/>');
    o.push('<text x="' + ((L + W - R) / 2).toFixed(1) + '" y="' + (H - 10) + '" text-anchor="middle" font-size="11" fill="#5e5d5b">放行集整牌错误率（%）</text>');
    o.push('</svg>');
    return o.join('');
  }

  function renderCompare(name) {
    var s = D.eval.compare_dev.sets[name];
    $('#chart-curve').innerHTML = curveSVG(name);
    $('#chart-bar').innerHTML = barSVG(name);
    $('#note-curve').textContent = '数据：data/eval/compare_dev.json → sets.' + name + '.methods.{D,S,R0}.curve';
    $('#note-bar').textContent = '数据：data/eval/compare_dev.json → sets.' + name + '.methods.*.at080（n = ' + s.n + '）';
  }

  /* ---------------- 创新点与算法对比页：只画两张图 ---------------- */
  function initCompare() {
    if (!$('#chart-curve')) { return; }
    var seg = $('.seg[data-filter="cmp"]');
    if (seg) {
      seg.addEventListener('click', function (e) {
        var b = e.target.closest('button');
        if (!b) { return; }
        $$('button', seg).forEach(function (x) { x.classList.remove('on'); });
        b.classList.add('on');
        renderCompare(b.getAttribute('data-v'));
      });
    }
    renderCompare('snow_dev');
  }

  /* ---------------- 工作台 ---------------- */
  function initWorkbench() {
    var grid = $('#lib-grid');
    if (!grid) { return; }

    var PAGE = 120, MAX_CARDS = 40;
    var state = { set: 'all', cat: 'all', shown: PAGE, items: [], mode: '', cov: 0.8 };

    function filtered() {
      return D.dev.images.filter(function (x) {
        return (state.set === 'all' || x.set === state.set) &&
               (state.cat === 'all' || x.cat === state.cat);
      });
    }
    function activeItems() { return state.items.length ? state.items : filtered(); }
    function scopeText() {
      return state.items.length
        ? '已放入工作台的 ' + state.items.length + ' 张'
        : '当前筛选结果 ' + filtered().length + ' 张';
    }

    /* 素材库 */
    function renderLib() {
      var list = filtered(), frag = document.createDocumentFragment();
      grid.innerHTML = '';
      list.slice(0, state.shown).forEach(function (x) {
        var b = document.createElement('button');
        b.className = 'thumb';
        b.setAttribute('draggable', 'true');
        b.setAttribute('data-i', x.i);
        b.setAttribute('title', SET_NAME[x.set] + ' · ' + CAT_NAME[x.cat] + ' · 点击或拖入工作台');
        b.innerHTML = '<img loading="lazy" src="' + esc(x.img) + '" alt="' +
          esc(SET_NAME[x.set] + ' 第 ' + x.i + ' 张裁剪图') + '">' +
          '<span class="cap"><span class="badge ' + CAT_CLASS[x.cat] + '">' + esc(x.cat === 'OK' ? '✓' : x.cat) +
          '</span><span>#' + x.i + '</span></span>';
        frag.appendChild(b);
      });
      grid.appendChild(frag);
      $('#lib-count').textContent = '筛选结果 ' + list.length + ' 张 · 已显示 ' +
        Math.min(state.shown, list.length) + ' 张';
      $('#lib-more').style.display = list.length > state.shown ? '' : 'none';
      markPicked();
    }
    function markPicked() {
      var picked = {};
      state.items.forEach(function (x) { picked[x.i] = 1; });
      $$('.thumb', grid).forEach(function (b) {
        b.classList.toggle('picked', !!picked[b.getAttribute('data-i')]);
      });
    }

    /* 单图结果 */
    function cardHTML(x) {
      var rows = VIEW_KEYS.map(function (v, i) {
        var pred = (x.p[i] === '' || x.p[i] === null || x.p[i] === undefined) ? '（空）' : esc(x.p[i]);
        return '<tr><td>' + esc(VIEW_NAMES[v]) + '</td><td class="plate">' + pred +
               '</td><td class="sc">' + x.s[i].toFixed(4) + '</td></tr>';
      }).join('');
      var dec = x.d
        ? '<span class="dec review">三视角答案不一致 → 转人工复核</span>'
        : '<span class="dec pass">三个答案一致 → 放行原图答案</span>';
      return '<article class="rcard">' +
        '<div class="rc-h"><span class="badge ' + CAT_CLASS[x.cat] + '">' + esc(x.cat === 'OK' ? '✓' : x.cat) +
        '</span><span>#' + x.i + '</span><span>' + esc(SET_NAME[x.set]) + '</span><span>' + esc(x.cls) + '</span></div>' +
        '<img src="' + esc(x.img) + '" alt="第 ' + x.i + ' 张车牌裁剪图">' +
        '<table class="views">' + rows + '</table>' + dec +
        '<details><summary>真值（默认折叠）</summary><p>真值 <b class="num">' + esc(x.label) +
        '</b>；原图答案' + (x.w[0] ? '正确' : '错误') + '。</p></details></article>';
    }
    function renderSingle() {
      var box = $('#single');
      if (!state.items.length) {
        box.innerHTML = '<p class="fine">工作台是空的：把左边的缩略图拖进来，或点一下；也可以直接点“批量处理当前筛选结果”。</p>';
        return;
      }
      var html = state.items.slice(0, MAX_CARDS).map(cardHTML).join('');
      if (state.items.length > MAX_CARDS) {
        html += '<p class="fine">只显示前 ' + MAX_CARDS + ' 张，共 ' + state.items.length + ' 张。</p>';
      }
      box.innerHTML = html;
    }

    /* 批量结果 + 滑块 */
    function statHTML(tag, big, sub) {
      return '<div class="stat"><span class="tag">' + tag + '</span><div class="big">' + big +
             '</div><div class="sub">' + sub + '</div></div>';
    }
    function renderBatch() {
      var items = activeItems(), st = batchStats(items);
      $('#batch-scope').textContent = scopeText();
      $('#batch-stats').innerHTML =
        statHTML('处理张数', st.n, 'dev 逐图预测回放') +
        statHTML('复核率（规则 D 自然复核率）', pct(st.reviewRate), '转人工 ' + st.review + ' 张') +
        statHTML('放行集整牌错误率（规则 D）', pct(st.releasedErr), '放行 ' + st.released + ' 张') +
        statHTML('不复核整牌错误率', pct(st.baseErr), '对照：全部放行') +
        statHTML('分歧抓到 A', st.A, '不一致且原图错') +
        statHTML('分歧冤枉 B', st.B, '不一致但原图对') +
        statHTML('一致却错 C', st.C, '规则漏掉的错');
      renderSlider();
    }
    function renderSlider() {
      var items = activeItems();
      if (!items.length) { $('#slider-stats').innerHTML = ''; return; }
      var oD = releaseOrder(items, 'D'), oS = releaseOrder(items, 'S');
      var n = items.length, k = Math.max(1, pyRound(state.cov * n));
      var d = riskAt(items, oD, state.cov), s = riskAt(items, oS, state.cov);
      $('#cov-val').textContent = Math.round(state.cov * 100) + '%';
      $('#slider-stats').innerHTML =
        statHTML('复核率', pct((n - k) / n, 0), '放行 ' + k + ' / ' + n + ' 张（实际覆盖率 ' + pct(k / n, 0) + '）') +
        statHTML('规则 D 放行集错误率', pct(d), '先复核不一致的图') +
        statHTML('规则 S 放行集错误率', pct(s), '只看原图把握分') +
        statHTML('D − S', pt((d - s) * 100), '负值 = D 更低');
    }

    /* 事件 */
    function addItems(list) {
      var seen = {};
      state.items.forEach(function (x) { seen[x.i] = 1; });
      list.forEach(function (x) { if (!seen[x.i]) { seen[x.i] = 1; state.items.push(x); } });
      state.mode = 'select';
      renderSingle(); renderBatch(); markPicked();
    }
    function byIndex(i) { return D.dev.images[i - 1]; }

    $$('.seg[data-filter]').forEach(function (seg) {
      seg.addEventListener('click', function (e) {
        var b = e.target.closest('button');
        if (!b) { return; }
        $$('button', seg).forEach(function (x) { x.classList.remove('on'); });
        b.classList.add('on');
        var kind = seg.getAttribute('data-filter'), v = b.getAttribute('data-v');
        state[kind] = v; state.shown = PAGE;
        renderLib(); renderBatch();
      });
    });

    var suppressClickUntil = 0;
    grid.addEventListener('click', function (e) {
      var b = e.target.closest('.thumb');
      if (!b || Date.now() < suppressClickUntil) { return; }
      addItems([byIndex(+b.getAttribute('data-i'))]);
    });
    grid.addEventListener('dragstart', function (e) {
      var b = e.target.closest('.thumb');
      if (!b) { return; }
      e.dataTransfer.setData('text/plain', b.getAttribute('data-i'));
      e.dataTransfer.effectAllowed = 'copy';
      endPointerDrag(null, false);          // 原生拖放接管：撤掉指针拖放的浮标
    });
    $('#lib-more').addEventListener('click', function () {
      state.shown += PAGE; renderLib();
    });

    var drop = $('#drop');
    drop.addEventListener('dragover', function (e) { e.preventDefault(); drop.classList.add('over'); });
    drop.addEventListener('dragleave', function () { drop.classList.remove('over'); });
    drop.addEventListener('drop', function (e) {
      e.preventDefault(); drop.classList.remove('over');
      var raw = (e.dataTransfer.getData('text/plain') || '').split(',');
      var list = raw.map(function (t) { return byIndex(parseInt(t, 10)); })
                    .filter(function (x) { return x && !isNaN(x.i); });
      if (list.length) { addItems(list); }
    });

    /* 指针拖放：不依赖原生 HTML5 拖放（鼠标可用；触屏仍走原生拖放，避免抢走滚动） */
    var pdrag = null;
    function overDrop(x, y) {
      var r = drop.getBoundingClientRect();
      return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
    }
    function endPointerDrag(e, commit) {
      if (!pdrag) { return; }
      var p = pdrag;
      pdrag = null;
      if (p.ghost && p.ghost.parentNode) { p.ghost.parentNode.removeChild(p.ghost); }
      drop.classList.remove('over');
      if (!p.active) { return; }
      suppressClickUntil = Date.now() + 80;
      if (commit && e && overDrop(e.clientX, e.clientY)) {
        var x = byIndex(+p.i);
        if (x) { addItems([x]); }
      }
    }
    grid.addEventListener('pointerdown', function (e) {
      var b = e.target.closest('.thumb');
      if (!b || e.pointerType !== 'mouse' || e.button !== 0) { return; }
      pdrag = { i: b.getAttribute('data-i'), x0: e.clientX, y0: e.clientY, active: false, ghost: null };
    });
    document.addEventListener('pointermove', function (e) {
      if (!pdrag) { return; }
      var dx = e.clientX - pdrag.x0, dy = e.clientY - pdrag.y0;
      if (!pdrag.active) {
        if (dx * dx + dy * dy < 64) { return; }
        pdrag.active = true;
        pdrag.ghost = document.createElement('div');
        pdrag.ghost.className = 'drag-ghost';
        pdrag.ghost.textContent = '#' + pdrag.i;
        document.body.appendChild(pdrag.ghost);
      }
      pdrag.ghost.style.transform = 'translate(' + (e.clientX + 12) + 'px,' + (e.clientY + 12) + 'px)';
      drop.classList.toggle('over', overDrop(e.clientX, e.clientY));
    });
    document.addEventListener('pointerup', function (e) { endPointerDrag(e, true); });
    document.addEventListener('pointercancel', function () { endPointerDrag(null, false); });

    $('#btn-batch').addEventListener('click', function () {
      state.items = filtered().slice(); state.mode = 'batch';
      renderSingle(); renderBatch(); markPicked();
    });
    $('#btn-clear').addEventListener('click', function () {
      state.items = []; state.mode = '';
      renderSingle(); renderBatch(); markPicked();
    });
    $('#cov').addEventListener('input', function (e) {
      state.cov = (+e.target.value) / 100; renderSlider();
    });

    renderLib(); renderSingle(); renderBatch();
  }

  initToc();
  initWorkbench();
  initCompare();
})();
