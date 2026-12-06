(function (root) {
  'use strict';

  const NS = 'http://www.w3.org/2000/svg';
  const POS = '#e8834f';
  const NEG = '#3fa8c4';
  const MONO = 'ui-monospace, Consolas, "Courier New", monospace';

  function el(tag, attrs) {
    const n = document.createElementNS(NS, tag);
    for (const k in attrs) n.setAttribute(k, attrs[k]);
    return n;
  }

  function hexToRgb(h) {
    return [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
  }
  function mix(a, b, t) {
    const A = hexToRgb(a), B = hexToRgb(b);
    return 'rgb(' + Math.round(A[0] + (B[0] - A[0]) * t) + ',' +
      Math.round(A[1] + (B[1] - A[1]) * t) + ',' +
      Math.round(A[2] + (B[2] - A[2]) * t) + ')';
  }

  /* ---------------- 网络图 ---------------- */

  // 每层挑一个“人话”说法，贴在层标题下面
  const HEADERS = [
    { n: '输入 · 8', s: '今天的八个事实' },
    { n: '隐藏 1 · 6', s: '找组合线索' },
    { n: '隐藏 2 · 4', s: '权衡取舍' },
    { n: '输出 · 1', s: '拍板' }
  ];

  function NetworkViz(host, opts) {
    opts = opts || {};
    this.host = host;
    this.sizes = opts.sizes || [8, 6, 4, 1];
    this.showLabels = opts.showLabels !== false;
    this.H = opts.height || 640;
    this.VW = opts.width || 1100;
    this.onNodeClick = opts.onNodeClick || null;
    this.onHover = opts.onHover || null;
    this.describe = opts.describe || null;
    this.inputText = opts.inputText || null;
    this.labels = opts.labels || [];
    this.edgeAlpha = opts.edgeAlpha || 1;
    this.showAll = !!opts.showAll;
    this.hover = null;
    this.pinned = null;
    this.build();
  }

  NetworkViz.prototype.build = function () {
    const sizes = this.sizes, H = this.H, VW = this.VW, show = this.showLabels;
    const self = this;

    const padL = show ? 202 : Math.round(VW * 0.10);
    const padR = show ? 172 : Math.round(VW * 0.15);
    const padT = show ? 82 : 24;
    const padB = show ? 26 : 18;
    const maxN = Math.max.apply(null, sizes);
    const gap = Math.min(show ? 74 : 50, (H - padT - padB) / (maxN - 1));
    const cy = padT + (H - padT - padB) / 2;
    const R = show ? { i: 11, h: 13, o: 17 } : { i: 6.5, h: 7.5, o: 10 };

    this.positions = [];
    this.layersX = [];
    for (let l = 0; l < sizes.length; l++) {
      const x = padL + ((VW - padL - padR) * l) / (sizes.length - 1);
      this.layersX.push(x);
      const n = sizes[l];
      const col = [];
      const top = cy - ((n - 1) * gap) / 2;
      for (let i = 0; i < n; i++) col.push(top + i * gap);
      this.positions.push(col);
    }

    const svg = el('svg', {
      viewBox: '0 0 ' + VW + ' ' + H,
      preserveAspectRatio: 'xMidYMid meet',
      role: 'img'
    });
    const ttl = el('title');
    ttl.textContent = '多层感知机结构图：8 个输入、6 和 4 个隐藏单元、1 个输出。每个节点都可以悬停或点击查看说明。';
    svg.appendChild(ttl);

    const gEdges = el('g', {});
    const gNodes = el('g', {});
    const gText = el('g', {});
    svg.appendChild(gEdges);
    svg.appendChild(gNodes);
    svg.appendChild(gText);

    /* ---- 连线 ---- */
    this.edgeEls = [];
    this.nodeEls = [];

    for (let l = 0; l < sizes.length - 1; l++) {
      const from = this.positions[l], to = this.positions[l + 1];
      const x1 = this.layersX[l], x2 = this.layersX[l + 1];
      for (let o = 0; o < to.length; o++) {
        for (let i = 0; i < from.length; i++) {
          const line = el('line', {
            x1: x1, y1: from[i], x2: x2, y2: to[o],
            stroke: '#3a4453', 'stroke-width': 0.6, opacity: 0.1,
            'stroke-linecap': 'round'
          });
          line.setAttribute('class', 'net-edge');
          gEdges.appendChild(line);
          this.edgeEls.push({ el: line, l: l, o: o, i: i });
        }
      }
    }

    /* ---- 层标题 ---- */
    if (show) {
      for (let l = 0; l < sizes.length; l++) {
        const hx = this.layersX[l];
        const hn = el('text', {
          x: hx, y: 30, 'text-anchor': 'middle',
          fill: '#5c6a7d', 'font-size': 11, 'font-family': MONO, 'letter-spacing': '.4'
        });
        hn.textContent = HEADERS[l] ? HEADERS[l].n : '层 ' + l;
        gText.appendChild(hn);

        const hs = el('text', {
          x: hx, y: 50, 'text-anchor': 'middle',
          fill: l === sizes.length - 1 ? '#a9744f' : '#7b8798', 'font-size': 12.5
        });
        hs.textContent = HEADERS[l] ? HEADERS[l].s : '';
        gText.appendChild(hs);
      }
    }

    /* ---- 节点 ---- */
    for (let l = 0; l < sizes.length; l++) {
      this.nodeEls.push([]);
      const isOut = l === sizes.length - 1;
      for (let i = 0; i < sizes[l]; i++) {
        const r = isOut ? R.o : l === 0 ? R.i : R.h;
        const nx = this.layersX[l], ny = this.positions[l][i];

        const c = el('circle', {
          cx: nx, cy: ny, r: r, fill: '#1c232d', stroke: '#3a4453', 'stroke-width': 1
        });
        c.setAttribute('class', 'net-node');
        gNodes.appendChild(c);

        const hit = el('circle', {
          cx: nx, cy: ny, r: r + 10, fill: 'transparent'
        });
        hit.setAttribute('class', 'net-hit');
        gNodes.appendChild(hit);

        let num = null;
        if (l > 0 && !isOut) {
          num = el('text', {
            x: nx, y: ny, 'text-anchor': 'middle', 'dominant-baseline': 'central',
            'font-size': 10, 'font-family': MONO, fill: '#8b95a7', 'pointer-events': 'none'
          });
          num.textContent = String(i + 1);
          gText.appendChild(num);
        }

        this.nodeEls[l].push({ c: c, hit: hit, num: num, r: r });

        (function (l, i) {
          hit.addEventListener('mouseenter', function (ev) {
            self.hover = l + ':' + i;
            self.paint(self.weights, self.acts, self.baseOut);
            self.showTip(l, i, ev);
            if (self.onHover) self.onHover(l, i);
          });
          hit.addEventListener('mousemove', function (ev) { self.moveTip(ev); });
          hit.addEventListener('mouseleave', function () {
            self.hover = null;
            self.paint(self.weights, self.acts, self.baseOut);
            self.hideTip();
          });
          hit.addEventListener('click', function () {
            const key = l + ':' + i;
            self.pinned = self.pinned === key ? null : key;
            self.paint(self.weights, self.acts, self.baseOut);
            if (self.onNodeClick) self.onNodeClick(l, i);
          });
        })(l, i);
      }
    }

    /* ---- 输入层：名字 + 今天的数值，做成两列表格 ---- */
    this.inputVals = [];
    if (show) {
      for (let i = 0; i < sizes[0]; i++) {
        const y = this.positions[0][i];

        const vt = el('text', {
          x: padL - 132, y: y, 'text-anchor': 'end', 'dominant-baseline': 'central',
          fill: '#7d8798', 'font-size': 12, 'font-family': MONO
        });
        vt.textContent = '—';
        gText.appendChild(vt);
        this.inputVals.push(vt);

        const nm = el('text', {
          x: padL - 118, y: y, 'text-anchor': 'start', 'dominant-baseline': 'central',
          fill: '#aeb9c9', 'font-size': 13
        });
        nm.textContent = this.labels[i] || '';
        gText.appendChild(nm);
      }
    }

    /* ---- 输出数值 ---- */
    const ox = this.layersX[sizes.length - 1];
    const oy = this.positions[sizes.length - 1][0];

    this.outText = el('text', {
      x: ox + 26, y: oy, 'dominant-baseline': 'central',
      fill: POS, 'font-size': show ? 21 : 22, 'font-family': MONO
    });
    this.outText.textContent = '—';
    gText.appendChild(this.outText);

    if (show) {
      const cap = el('text', {
        x: ox + 26, y: oy - 30, 'dominant-baseline': 'central',
        fill: '#5c6a7d', 'font-size': 10.5, 'font-family': MONO, 'letter-spacing': '.3'
      });
      cap.textContent = 'P(去)';
      gText.appendChild(cap);

      const thr = el('text', {
        x: ox + 26, y: oy + 26, 'dominant-baseline': 'central',
        fill: '#4d5868', 'font-size': 10.5, 'font-family': MONO
      });
      thr.textContent = '阈值 0.50';
      gText.appendChild(thr);
    }

    /* ---- 选中环（钉住的那个点） ---- */
    this.ring = el('circle', {
      cx: 0, cy: 0, r: 0, fill: 'none', stroke: '#ffffff',
      'stroke-width': 1, 'stroke-dasharray': '3 4', opacity: 0, 'pointer-events': 'none'
    });
    gText.appendChild(this.ring);

    hostAppend(this.host, svg);
    this.svg = svg;
    this.nodeGroup = gNodes;
  };

  function hostAppend(host, svg) {
    while (host.firstChild) host.removeChild(host.firstChild);
    host.appendChild(svg);
  }

  NetworkViz.prototype.setShowAll = function (v) {
    this.showAll = !!v;
    this.paint(this.weights, this.acts, this.baseOut);
  };

  NetworkViz.prototype.update = function (weights, acts, outProb) {
    this.weights = weights;
    this.acts = acts;
    this.baseOut = outProb;
    this.paint(weights, acts, outProb);
  };

  NetworkViz.prototype.paint = function (weights, acts, outProb) {
    if (!weights) return;
    const active = this.hover || this.pinned;

    if (this.outText) {
      this.outText.textContent = (outProb != null) ? outProb.toFixed(2) : '—';
      this.outText.setAttribute('fill', outProb != null && outProb >= 0.5 ? POS : NEG);
    }

    if (this.inputVals && acts && acts[0]) {
      const txt = this.inputText ? this.inputText(acts[0]) : null;
      for (let i = 0; i < this.inputVals.length; i++) {
        this.inputVals[i].textContent = txt ? txt[i] : Number(acts[0][i]).toFixed(2);
      }
    }

    // 以全网最大权重为 1 做归一化，保证弱线真的很淡
    let maxW = 1e-9;
    for (let l = 0; l < weights.length; l++) {
      for (let o = 0; o < weights[l].length; o++) {
        const row = weights[l][o];
        for (let i = 0; i < row.length; i++) maxW = Math.max(maxW, Math.abs(row[i]));
      }
    }

    for (let k = 0; k < this.edgeEls.length; k++) {
      const e = this.edgeEls[k];
      const w = weights[e.l][e.o][e.i];
      const t = Math.min(1, Math.abs(w) / maxW);
      const on = active ? (active === e.l + ':' + e.i || active === (e.l + 1) + ':' + e.o) : true;

      let a;
      if (active) {
        a = on ? (0.22 + 0.74 * t) : 0.014;
      } else if (!this.showAll && t < 0.16) {
        a = 0.012;
      } else {
        a = 0.05 + 0.8 * Math.pow(t, 1.55);
      }

      e.el.setAttribute('stroke', w >= 0 ? POS : NEG);
      e.el.setAttribute('stroke-width', (0.45 + t * 3.3).toFixed(2));
      e.el.setAttribute('opacity', (a * this.edgeAlpha).toFixed(3));
    }

    for (let l = 0; l < this.nodeEls.length; l++) {
      const a = acts ? acts[l] : null;
      const isOut = l === this.nodeEls.length - 1;
      for (let i = 0; i < this.nodeEls[l].length; i++) {
        const n = this.nodeEls[l][i];
        const act = a ? Math.max(0, Math.min(1, a[i])) : 0.1;
        const k = Math.pow(act, 0.8);

        n.c.setAttribute('fill', mix('#151b24', isOut ? POS : '#ffe6cf', k * 0.92));
        n.c.setAttribute('stroke', act > 0.45 ? (isOut ? POS : '#e9bd94') : '#3a4453');
        n.c.setAttribute('stroke-width', act > 0.45 ? 1.6 : 1);

        if (active === l + ':' + i) {
          n.c.setAttribute('stroke', '#ffffff');
          n.c.setAttribute('stroke-width', 2.2);
        }

        if (n.num) n.num.setAttribute('fill', mix('#79849a', '#2b1709', k));
      }
    }

    if (this.ring) {
      const pk = this.pinned;
      if (pk) {
        const p = pk.split(':');
        const L = +p[0], I = +p[1];
        const n = this.nodeEls[L][I];
        this.ring.setAttribute('cx', this.layersX[L]);
        this.ring.setAttribute('cy', this.positions[L][I]);
        this.ring.setAttribute('r', n.r + 6);
        this.ring.setAttribute('opacity', 0.55);
      } else {
        this.ring.setAttribute('opacity', 0);
      }
    }
  };

  /* ---- 悬停浮层 ---- */
  NetworkViz.prototype.showTip = function (l, i, ev) {
    if (!this.describe) return;
    if (!this.tip) {
      this.tip = document.createElement('div');
      this.tip.className = 'net-tip';
      document.body.appendChild(this.tip);
    }
    const d = this.describe(l, i);
    this.tip.innerHTML =
      '<b>' + d.title + '</b>' +
      (d.sub ? '<span>' + d.sub + '</span>' : '') +
      (d.body ? '<p>' + d.body + '</p>' : '');
    this.tip.style.display = 'block';
    this.moveTip(ev);
  };

  NetworkViz.prototype.moveTip = function (ev) {
    if (!this.tip || this.tip.style.display === 'none') return;
    const pad = 16;
    const w = this.tip.offsetWidth, h = this.tip.offsetHeight;
    let x = ev.clientX + pad;
    let y = ev.clientY + pad;
    if (x + w > window.innerWidth - 10) x = ev.clientX - w - pad;
    if (y + h > window.innerHeight - 10) y = ev.clientY - h - pad;
    this.tip.style.left = x + 'px';
    this.tip.style.top = y + 'px';
  };

  NetworkViz.prototype.hideTip = function () {
    if (this.tip) this.tip.style.display = 'none';
  };

  /* ---------------- 损失曲线 ---------------- */
  function drawLoss(canvas, hist) {
    const dpr = window.devicePixelRatio || 1;
    const w = canvas.clientWidth, h = canvas.clientHeight;
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const padL = 44, padR = 14, padT = 16, padB = 28;
    const iw = w - padL - padR, ih = h - padT - padB;
    const maxStep = 3000;
    let ymax = 0.75;
    hist.train.forEach((p) => (ymax = Math.max(ymax, p.loss)));
    hist.test.forEach((p) => (ymax = Math.max(ymax, p.loss)));
    ymax = Math.min(1.6, ymax * 1.06);

    const X = (s) => padL + (s / maxStep) * iw;
    const Y = (v) => padT + ih - (v / ymax) * ih;

    ctx.strokeStyle = '#1a212b';
    ctx.lineWidth = 1;
    ctx.font = '10px ui-monospace, Consolas, monospace';
    ctx.fillStyle = '#4a5464';
    ctx.textAlign = 'right';
    for (let i = 0; i <= 4; i++) {
      const v = (ymax / 4) * i;
      const y = Y(v);
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(w - padR, y);
      ctx.stroke();
      ctx.fillText(v.toFixed(2), padL - 8, y + 3);
    }
    ctx.textAlign = 'center';
    for (let i = 0; i <= 6; i++) {
      const s = (maxStep / 6) * i;
      ctx.fillText(String(Math.round(s)), X(s), h - 8);
    }
    ctx.textAlign = 'left';
    ctx.fillText('轮次', padL, padT - 4);

    function line(data, color) {
      if (data.length < 2) return;
      ctx.beginPath();
      data.forEach((p, i) => {
        const x = X(p.i), y = Y(p.loss);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.8;
      ctx.lineJoin = 'round';
      ctx.stroke();
    }

    line(hist.test, '#7e8bd0');
    line(hist.train, '#e7b34a');

    const last = hist.train[hist.train.length - 1];
    if (last) {
      ctx.beginPath();
      ctx.arc(X(last.i), Y(last.loss), 3, 0, Math.PI * 2);
      ctx.fillStyle = '#e7b34a';
      ctx.fill();
    }
  }

  /* ---------------- 决策边界热力图 ---------------- */
  function drawHeat(canvas, ctxData) {
    const dpr = window.devicePixelRatio || 1;
    const w = canvas.clientWidth, h = canvas.clientHeight;
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    const g = canvas.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, h);

    const padL = 42, padR = 12, padT = 12, padB = 44;
    const iw = w - padL - padR, ih = h - padT - padB;

    const COLS = 136, ROWS = 104;
    const netGrid = [], ruleGrid = [];
    const { net, weather, ratio } = ctxData;

    const TMAX = 35, TMIN = 5;
    for (let r = 0; r < ROWS; r++) {
      const temp = TMAX - (r / (ROWS - 1)) * (TMAX - TMIN);
      const rowN = [], rowR = [];
      for (let c = 0; c < COLS; c++) {
        const will = (c / (COLS - 1)) * 100;
        const x = [
          will / 100, will / 100, will / 100,
          weather === 0 ? 1 : 0, weather === 1 ? 1 : 0, weather === 2 ? 1 : 0,
          Math.max(0, Math.min(1, (temp + 5) / 43)),
          Math.min(ratio, 2) / 2
        ];
        rowN.push(net.predict(x));
        rowR.push(DataGen.rule({ weather: weather, temp: temp, w: [will, will, will], ratio: ratio }));
      }
      netGrid.push(rowN);
      ruleGrid.push(rowR);
    }

    for (let r = 0; r < ROWS; r++) {
      for (let c = 0; c < COLS; c++) {
        const p = netGrid[r][c];
        const col = p < 0.5
          ? mix('#132a40', '#2a2f3d', p / 0.5)
          : mix('#2a2f3d', '#a35228', (p - 0.5) / 0.5);
        g.fillStyle = col;
        const x = padL + (c / COLS) * iw;
        const y = padT + (r / ROWS) * ih;
        g.fillRect(x, y, iw / COLS + 0.7, ih / ROWS + 0.7);
      }
    }

    const dx = iw / COLS, dy = ih / ROWS;
    const cx = (c) => padL + (c + 0.5) * dx;
    const cy = (r) => padT + (r + 0.5) * dy;

    function contour(grid, color, width, dash) {
      g.strokeStyle = color;
      g.lineWidth = width;
      g.setLineDash(dash || []);
      g.beginPath();
      for (let r = 0; r < ROWS - 1; r++) {
        for (let c = 0; c < COLS - 1; c++) {
          const a = grid[r][c], b = grid[r][c + 1], d = grid[r + 1][c], e = grid[r + 1][c + 1];
          const pts = [];
          if ((a < 0.5) !== (b < 0.5)) pts.push([cx(c) + dx / 2, cy(r)]);
          if ((a < 0.5) !== (d < 0.5)) pts.push([cx(c), cy(r) + dy / 2]);
          if ((b < 0.5) !== (e < 0.5)) pts.push([cx(c + 1), cy(r) + dy / 2]);
          if ((d < 0.5) !== (e < 0.5)) pts.push([cx(c) + dx / 2, cy(r + 1)]);
          if (pts.length >= 2) {
            g.moveTo(pts[0][0], pts[0][1]);
            g.lineTo(pts[1][0], pts[1][1]);
          }
        }
      }
      g.stroke();
      g.setLineDash([]);
    }

    g.save();
    g.shadowColor = 'rgba(63,168,196,.55)';
    g.shadowBlur = 7;
    contour(ruleGrid, '#5fc4de', 1.9, [5, 4]);
    g.restore();
    g.save();
    g.shadowColor = 'rgba(232,131,79,.6)';
    g.shadowBlur = 7;
    contour(netGrid, '#f09055', 2.1, []);
    g.restore();

    g.fillStyle = '#4a5464';
    g.font = '10px ui-monospace, Consolas, monospace';
    g.textAlign = 'center';
    for (let i = 0; i <= 4; i++) {
      const will = (i / 4) * 100;
      g.fillText(String(will), padL + (i / 4) * iw, h - 26);
    }
    g.textAlign = 'right';
    const temps = [35, 28, 22, 15, 5];
    temps.forEach((tp) => {
      const y = padT + ((TMAX - tp) / (TMAX - TMIN)) * ih;
      g.fillText(tp + '°', padL - 8, y + 3);
    });
    g.textAlign = 'center';
    g.fillStyle = '#626d7e';
    g.font = '11px system-ui, "PingFang SC", sans-serif';
    g.fillText('平均意愿（三人同值）', padL + iw / 2, h - 8);
  }

  /* ---------------- 混淆矩阵 ---------------- */
  function renderConfusion(host, c) {
    const cells = [
      { k: '真去 · 判去', v: c.tp, cls: 'good' },
      { k: '真不去 · 判去', v: c.fp, cls: 'bad' },
      { k: '真去 · 判不去', v: c.fn, cls: 'bad' },
      { k: '真不去 · 判不去', v: c.tn, cls: 'good' }
    ];
    host.innerHTML = cells.map((x) =>
      '<div class="conf-cell ' + x.cls + '"><span>' + x.k + '</span><b>' + x.v + '</b></div>'
    ).join('');
  }

  const api = { NetworkViz: NetworkViz, drawLoss: drawLoss, drawHeat: drawHeat, renderConfusion: renderConfusion };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.Viz = api;
})(typeof window !== 'undefined' ? window : globalThis);
