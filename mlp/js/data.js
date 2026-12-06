(function (root) {
  'use strict';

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

  function gauss(rnd) {
    let u = 0, v = 0;
    while (u === 0) u = rnd();
    while (v === 0) v = rnd();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  }

  const clamp = (x, a, b) => Math.min(b, Math.max(a, x));

  const WEATHER = [
    { name: '晴', base: 1.0, prob: 0.45 },
    { name: '多云', base: 0.55, prob: 0.35 },
    {
      name: '雨',
      base: 0.18,
      prob: 0.2 }
  ];

  // 气温独立于天气采样：若让“晴天必然热、雨天必然冷”，网络就会把气温当成天气的代理，
  // 学不到「22°C 最舒服」这条真正的曲线。sd = 7 时 -5~38 基本被覆盖。
  const TEMP_MU = 22;
  const TEMP_SD = 7;

  const FEATURES = [
    { key: 'w0', label: '小林意愿', short: '小林', kind: 'will' },
    { key: 'w1', label: '阿May意愿', short: '阿May', kind: 'will' },
    { key: 'w2', label: '老王意愿', short: '老王', kind: 'will' },
    { key: 'wsun', label: '天气·晴', short: '晴', kind: 'onehot' },
    { key: 'wcloud', label: '天气·多云', short: '多云', kind: 'onehot' },
    { key: 'wrain', label: '天气·雨', short: '雨', kind: 'onehot' },
    { key: 'temp', label: '气温', short: '气温', kind: 'temp' },
    { key: 'budget', label: '预算充足度', short: '预算', kind: 'budget' }
  ];

  // 温度舒适度：22°C 最优的钟形曲线，sigma = 9
  function tempComfort(t) {
    const d = t - 22;
    return Math.exp(-(d * d) / 162);
  }

  const STEEP = 32;
  const MID = 0.60;

  // 真实世界的“人类规则”，网络的唯一学习目标
  function rule(s, steep) {
    const ws = WEATHER[s.weather].base * tempComfort(s.temp);
    const avg = (s.w[0] + s.w[1] + s.w[2]) / 300;
    const m = (s.w[0] + s.w[1] + s.w[2]) / 3;
    const sd = Math.sqrt(
      (Math.pow(s.w[0] - m, 2) + Math.pow(s.w[1] - m, 2) + Math.pow(s.w[2] - m, 2)) / 3
    ) / 100;
    const cons = clamp(1 - sd / 0.45, 0, 1);
    const bf = Math.min(1, s.ratio);
    // 短板门：钱不够或有人不想去，都能一票否决，这是线性模型学不会的地方
    const gate = Math.min(avg, bf);
    const util = 0.28 * ws + 0.14 * avg + 0.4 * gate + 0.18 * cons;
    return 1 / (1 + Math.exp(-(steep || STEEP) * (util - MID)));
  }

  function ruleParts(s) {
    const ws = WEATHER[s.weather].base * tempComfort(s.temp);
    const avg = (s.w[0] + s.w[1] + s.w[2]) / 300;
    const m = (s.w[0] + s.w[1] + s.w[2]) / 3;
    const sd = Math.sqrt(
      (Math.pow(s.w[0] - m, 2) + Math.pow(s.w[1] - m, 2) + Math.pow(s.w[2] - m, 2)) / 3
    ) / 100;
    const cons = clamp(1 - sd / 0.45, 0, 1);
    const bf = Math.min(1, s.ratio);
    return { weather: ws, will: avg, budget: bf, consistency: cons, gate: Math.min(avg, bf) };
  }

  function encode(s) {
    return [
      s.w[0] / 100,
      s.w[1] / 100,
      s.w[2] / 100,
      s.weather === 0 ? 1 : 0,
      s.weather === 1 ? 1 : 0,
      s.weather === 2 ? 1 : 0,
      clamp((s.temp + 5) / 43, 0, 1),
      Math.min(s.ratio, 2) / 2
    ];
  }

  function makeSample(rnd, steep) {
    const r = rnd();
    let weather = 0;
    if (r > WEATHER[0].prob) weather = r > WEATHER[0].prob + WEATHER[1].prob ? 2 : 1;

    const temp = clamp(TEMP_MU + gauss(rnd) * TEMP_SD, -5, 38);

    const base = clamp(62 + gauss(rnd) * 16, 4, 98);
    const w = [
      clamp(base + gauss(rnd) * 15, 0, 100),
      clamp(base + gauss(rnd) * 15, 0, 100),
      clamp(base + gauss(rnd) * 15, 0, 100)
    ];

    const cost = 80 + rnd() * 240;
    const avail = clamp(190 + gauss(rnd) * 100, 0, 600);
    const ratio = avail / cost;

    const s = { weather: weather, temp: temp, w: w, cost: cost, avail: avail, ratio: ratio };
    s.p = rule(s, steep);
    s.label = rnd() < s.p ? 1 : 0;
    s.x = encode(s);
    return s;
  }

  function build(n, seed) {
    const rnd = mulberry32(seed || 20261205);
    const all = [];
    for (let i = 0; i < n; i++) all.push(makeSample(rnd));
    // 洗牌
    for (let i = all.length - 1; i > 0; i--) {
      const j = Math.floor(rnd() * (i + 1));
      const t = all[i]; all[i] = all[j]; all[j] = t;
    }
    const cut = Math.round(n * 0.8);
    const train = all.slice(0, cut);
    const test = all.slice(cut);
    const mean = new Array(8).fill(0);
    train.forEach(function (s) { for (let i = 0; i < 8; i++) mean[i] += s.x[i] / train.length; });
    const positives = all.filter(function (s) { return s.label === 1; }).length;
    return {
      train: train,
      test: test,
      all: all,
      mean: mean,
      positiveRate: positives / all.length
    };
  }

  const api = {
    mulberry32: mulberry32,
    gauss: gauss,
    clamp: clamp,
    WEATHER: WEATHER,
    FEATURES: FEATURES,
    tempComfort: tempComfort,
    rule: rule,
    ruleParts: ruleParts,
    encode: encode,
    makeSample: makeSample,
    build: build
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.DataGen = api;
})(typeof window !== 'undefined' ? window : globalThis);
