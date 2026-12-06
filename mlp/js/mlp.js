(function (root) {
  'use strict';

  const sigmoid = (z) => 1 / (1 + Math.exp(-z));
  const relu = (z) => (z > 0 ? z : 0);

  function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function Network(sizes, seed) {
    this.sizes = sizes.slice();
    this.rnd = mulberry32(seed || 7);
    this.layers = [];
    const rnd = this.rnd;

    for (let l = 0; l < sizes.length - 1; l++) {
      const nIn = sizes[l], nOut = sizes[l + 1];
      const isLast = l === sizes.length - 2;
      const scale = isLast ? Math.sqrt(1 / nIn) : Math.sqrt(2 / nIn);
      const W = [], b = [];
      for (let o = 0; o < nOut; o++) {
        const row = new Array(nIn);
        for (let i = 0; i < nIn; i++) row[i] = (rnd() * 2 - 1) * scale;
        W.push(row);
        b.push(0);
      }
      this.layers.push({ W: W, b: b });
    }
    this.reset();
  }

  Network.prototype.reset = function () {
    this.step = 0;
    this.history = { train: [], test: [] };
    this.mW = this.layers.map((L) => L.W.map((r) => r.map(() => 0)));
    this.vW = this.layers.map((L) => L.W.map((r) => r.map(() => 0)));
    this.mB = this.layers.map((L) => L.b.map(() => 0));
    this.vB = this.layers.map((L) => L.b.map(() => 0));
  };

  // 重新随机初始化权重
  Network.prototype.reinit = function () {
    const rnd = this.rnd;
    for (let l = 0; l < this.layers.length; l++) {
      const L = this.layers[l];
      const isLast = l === this.layers.length - 1;
      const nIn = L.W[0].length;
      const scale = isLast ? Math.sqrt(1 / nIn) : Math.sqrt(2 / nIn);
      for (let o = 0; o < L.W.length; o++) {
        for (let i = 0; i < nIn; i++) L.W[o][i] = (rnd() * 2 - 1) * scale;
        L.b[o] = 0;
      }
    }
    this.reset();
  };

  Network.prototype.forward = function (x) {
    const acts = [x];
    const zs = [null];
    let a = x;
    const L = this.layers;
    for (let l = 0; l < L.length; l++) {
      const isLast = l === L.length - 1;
      const lay = L[l];
      const z = new Array(lay.W.length);
      const out = new Array(lay.W.length);
      for (let o = 0; o < lay.W.length; o++) {
        const row = lay.W[o];
        let s = lay.b[o];
        for (let i = 0; i < a.length; i++) s += row[i] * a[i];
        z[o] = s;
        out[o] = isLast ? sigmoid(s) : relu(s);
      }
      acts.push(out);
      zs.push(z);
      a = out;
    }
    return { acts: acts, zs: zs, out: a[0] };
  };

  Network.prototype.predict = function (x) {
    return this.forward(x).out;
  };

  // 反事实：把这个节点的值换成别的，输出会变成多少
  // 用来回答“这个点此刻在把判断往上推还是往下拉”，单位就是概率
  Network.prototype.counterfactual = function (x, l, i, value) {
    const f = this.forward(x);
    const L = this.layers;
    if (l >= L.length) return f.out;

    const acts = f.acts.map((a) => a.slice());
    acts[l][i] = value;
    let a = acts[l];

    for (let k = l; k < L.length; k++) {
      const lay = L[k];
      const isLast = k === L.length - 1;
      const out = new Array(lay.W.length);
      for (let o = 0; o < lay.W.length; o++) {
        let s = lay.b[o];
        const row = lay.W[o];
        for (let j = 0; j < row.length; j++) s += row[j] * a[j];
        out[o] = isLast ? sigmoid(s) : relu(s);
      }
      a = out;
    }
    return a[0];
  };

  // 单个样本的前向 + 反向，把梯度累加进 grads
  Network.prototype._accumulate = function (x, y, grads, lossAcc) {
    const f = this.forward(x);
    const p = Math.max(1e-7, Math.min(1 - 1e-7, f.out));
    lossAcc.sum += -(y * Math.log(p) + (1 - y) * Math.log(1 - p));

    const L = this.layers;
    let delta = [p - y];

    for (let l = L.length - 1; l >= 0; l--) {
      const aPrev = f.acts[l];
      const lay = L[l];
      const gW = grads[l].W;
      const gB = grads[l].B;
      for (let o = 0; o < lay.W.length; o++) {
        const d = delta[o];
        const row = gW[o];
        for (let i = 0; i < aPrev.length; i++) row[i] += d * aPrev[i];
        gB[o] += d;
      }
      if (l > 0) {
        const next = new Array(aPrev.length);
        const zPrev = f.zs[l];
        for (let i = 0; i < aPrev.length; i++) {
          let s = 0;
          for (let o = 0; o < lay.W.length; o++) s += lay.W[o][i] * delta[o];
          next[i] = zPrev[i] > 0 ? s : 0;
        }
        delta = next;
      }
    }
    return f;
  };

  Network.prototype._zeroGrads = function (grads) {
    for (let l = 0; l < grads.length; l++) {
      const g = grads[l];
      for (let o = 0; o < g.W.length; o++) {
        for (let i = 0; i < g.W[o].length; i++) g.W[o][i] = 0;
        g.B[o] = 0;
      }
    }
  };

  Network.prototype._makeGrads = function () {
    return this.layers.map((L) => ({
      W: L.W.map((r) => r.map(() => 0)),
      B: L.b.map(() => 0)
    }));
  };

  // 一个 epoch（全批量），Adam 更新
  Network.prototype.trainEpoch = function (data, lr, l2) {
    const grads = this._makeGrads();
    const lossAcc = { sum: 0 };
    for (let i = 0; i < data.length; i++) {
      this._accumulate(data[i].x, data[i].label, grads, lossAcc);
    }
    const n = data.length;
    this.step++;
    const b1 = 0.9, b2 = 0.999, eps = 1e-8;
    const t = this.step;

    for (let l = 0; l < this.layers.length; l++) {
      const L = this.layers[l];
      for (let o = 0; o < L.W.length; o++) {
        for (let i = 0; i < L.W[o].length; i++) {
          let g = grads[l].W[o][i] / n;
          if (l2) g += l2 * L.W[o][i];
          this.mW[l][o][i] = b1 * this.mW[l][o][i] + (1 - b1) * g;
          this.vW[l][o][i] = b2 * this.vW[l][o][i] + (1 - b2) * g * g;
          const mh = this.mW[l][o][i] / (1 - Math.pow(b1, t));
          const vh = this.vW[l][o][i] / (1 - Math.pow(b2, t));
          L.W[o][i] -= (lr * mh) / (Math.sqrt(vh) + eps);
        }
        let gb = grads[l].B[o] / n;
        this.mB[l][o] = b1 * this.mB[l][o] + (1 - b1) * gb;
        this.vB[l][o] = b2 * this.vB[l][o] + (1 - b2) * gb * gb;
        const mbh = this.mB[l][o] / (1 - Math.pow(b1, t));
        const vbh = this.vB[l][o] / (1 - Math.pow(b2, t));
        L.b[o] -= (lr * mbh) / (Math.sqrt(vbh) + eps);
      }
    }
    return lossAcc.sum / n;
  };

  Network.prototype.loss = function (data) {
    let s = 0;
    for (let i = 0; i < data.length; i++) {
      const p = Math.max(1e-7, Math.min(1 - 1e-7, this.predict(data[i].x)));
      const y = data[i].label;
      s += -(y * Math.log(p) + (1 - y) * Math.log(1 - p));
    }
    return s / data.length;
  };

  Network.prototype.accuracy = function (data) {
    let ok = 0;
    for (let i = 0; i < data.length; i++) {
      if ((this.predict(data[i].x) >= 0.5 ? 1 : 0) === data[i].label) ok++;
    }
    return ok / data.length;
  };

  Network.prototype.confusion = function (data) {
    let tp = 0, fp = 0, fn = 0, tn = 0;
    for (let i = 0; i < data.length; i++) {
      const yhat = this.predict(data[i].x) >= 0.5 ? 1 : 0;
      const y = data[i].label;
      if (yhat === 1 && y === 1) tp++;
      else if (yhat === 1 && y === 0) fp++;
      else if (yhat === 0 && y === 1) fn++;
      else tn++;
    }
    return { tp: tp, fp: fp, fn: fn, tn: tn };
  };

  Network.prototype.paramCount = function () {
    let n = 0;
    this.layers.forEach((L) => {
      L.W.forEach((r) => (n += r.length));
      n += L.b.length;
    });
    return n;
  };

  const api = { Network: Network, sigmoid: sigmoid, relu: relu, mulberry32: mulberry32 };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.MLP = api;
})(typeof window !== 'undefined' ? window : globalThis);
