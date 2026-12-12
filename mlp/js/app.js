(function () {
  'use strict';

  const D = window.DataGen;
  const M = window.MLP;
  const V = window.Viz;

  const TOTAL = 3000;
  const PER_FRAME = 8;
  const LR = 0.01;

  const state = {
    ds: null,
    net: null,
    linAcc: null,
    ruleAcc: null,
    hist: { train: [], test: [] },
    playing: false,
    raf: 0,
    heatTimer: 0,
    sel: { l: 3, i: 0 },
    tbl: { filter: 'all', page: 0 },
    params: { w0: 85, w1: 40, w2: 30, wx: 0, temp: 27, avail: 200, cost: 220 }
  };

  const $ = (id) => document.getElementById(id);

  /* ---------- 初始化 ---------- */
  function init() {
    state.ds = D.build(1200, 20261205);
    state.net = new M.Network([8, 6, 4, 1], 42);

    let ok = 0;
    state.ds.all.forEach((s) => { if ((s.p >= 0.5 ? 1 : 0) === s.label) ok++; });
    state.ruleAcc = ok / state.ds.all.length;

    let okT = 0;
    state.ds.test.forEach((s) => { if ((s.p >= 0.5 ? 1 : 0) === s.label) okT++; });
    state.ruleAccTest = okT / state.ds.test.length;

    // 单层线性基线：同数据、同流程，只换结构
    const lin = new M.Network([8, 1], 42);
    for (let e = 0; e < 2000; e++) lin.trainEpoch(state.ds.train, 0.05, 0);
    state.linAcc = lin.accuracy(state.ds.test);

    $('ruleAcc').textContent = (state.ruleAcc * 100).toFixed(1) + '%';
    $('statTotal').textContent = state.ds.all.length;
    $('statTrain').textContent = state.ds.train.length;
    $('statTest').textContent = state.ds.test.length;
    $('statPos').textContent = (state.ds.positiveRate * 100).toFixed(1) + '%';
    $('scoreLin').textContent = (state.linAcc * 100).toFixed(1) + '%';
    $('scoreRule').textContent = (state.ruleAccTest * 100).toFixed(1) + '%';

    renderTable();

    const compact = window.innerWidth < 780;
    state.bigNet = new V.NetworkViz($('bigNet'), {
      sizes: [8, 6, 4, 1],
      height: compact ? 620 : 640,
      width: compact ? 660 : 1100,
      showLabels: true,
      labels: D.FEATURES.map((f) => f.label),
      onNodeClick: showNodeInfo,
      onHover: hoverNode,
      describe: describeNode,
      inputText: inputTexts
    });
    state.miniNet = new V.NetworkViz($('miniNet'), {
      sizes: [8, 6, 4, 1],
      height: 430,
      width: 420,
      showLabels: false,
      edgeAlpha: 0.62
    });

    state.hist.train = [{ i: 0, loss: state.net.loss(state.ds.train) }];
    state.hist.test = [{ i: 0, loss: state.net.loss(state.ds.test) }];

    // 热身 400 轮：让页面一打开就有判断力，而不是恒输出 50%
    stepOnce(400);

    bindUI();
    refreshAll(true);
    syncStats();
    $('netStatus').textContent = '已热身 400 轮 · 点「开始训练」跑完全程';
    $('netStatus').className = 'net-status trained';
    $('trainHint').textContent = '网络已经摸到点门道。继续训练到 3000 轮，看损失怎么彻底压平。';
    showNodeInfo(3, 0);
  }

  /* ---------- 样本表 ---------- */
  const PAGE_SIZE = 14;

  function tablePool() {
    const f = state.tbl.filter;
    return f === 'all' ? state.ds.test : state.ds.test.filter(
      (s) => String(s.label) === f
    );
  }

  function renderTable() {
    const pool = tablePool();
    const pages = Math.max(1, Math.ceil(pool.length / PAGE_SIZE));
    state.tbl.page = Math.max(0, Math.min(state.tbl.page, pages - 1));
    const from = state.tbl.page * PAGE_SIZE;
    const part = pool.slice(from, from + PAGE_SIZE);

    const rows = part.map((s) => {
      const cls = s.label === 1 ? 'tag-y' : 'tag-n';
      return '<tr>' +
        '<td>' + D.WEATHER[s.weather].name + '</td>' +
        '<td>' + s.temp.toFixed(0) + '°</td>' +
        '<td>' + s.w[0].toFixed(0) + '</td>' +
        '<td>' + s.w[1].toFixed(0) + '</td>' +
        '<td>' + s.w[2].toFixed(0) + '</td>' +
        '<td>' + s.ratio.toFixed(2) + '</td>' +
        '<td>' + s.p.toFixed(2) + '</td>' +
        '<td class="' + cls + '">' + (s.label === 1 ? '去' : '不去') + '</td>' +
        '</tr>';
    }).join('');
    document.querySelector('#sampleTable tbody').innerHTML = rows;

    const hint = $('sampleHint');
    if (hint) {
      const span = from + 1 + '–' + Math.min(from + PAGE_SIZE, pool.length);
      hint.textContent = '测试集 ' + state.ds.test.length + ' 条 · 第 ' + span + ' 条' +
        (state.tbl.filter === 'all' ? '' : '（筛出 ' + pool.length + ' 条）');
    }
    const pg = $('samplePage');
    if (pg) pg.textContent = (state.tbl.page + 1) + ' / ' + pages;
    const prev = $('samplePrev');
    const next = $('sampleNext');
    if (prev) prev.disabled = state.tbl.page === 0;
    if (next) next.disabled = state.tbl.page >= pages - 1;
  }

  /* ---------- 输入向量 ---------- */
  function currentInput() {
    const P = state.params;
    const ratio = P.avail / P.cost;
    return D.encode({ w: [P.w0, P.w1, P.w2], weather: P.wx, temp: P.temp, ratio: ratio });
  }

  function weightsOf(net) {
    return net.layers.map((L) => L.W);
  }

  /* ---------- 全量刷新 ---------- */
  function refreshAll(light) {
    const x = currentInput();
    const f = state.net.forward(x);
    const w = weightsOf(state.net);

    state.bigNet.update(w, f.acts, f.out);
    state.miniNet.update(w, f.acts, f.out);

    renderOutput(f.out);
    renderAttrib(x, f.out);
    if (!state.playing) {
      refreshDetail();
      scheduleHeat();
    }
    if (!light) syncStats();
  }

  function renderOutput(p) {
    const pct = p * 100;
    $('outProb').innerHTML = pct.toFixed(0) + '<span class="pct">% 会去</span>';
    const bar = $('probFill');
    bar.style.width = pct.toFixed(1) + '%';
    bar.style.background = p >= 0.5 ? 'var(--pos)' : 'var(--neg)';

    const word = $('outVerdict');
    let txt = '';
    if (p >= 0.78) txt = '走，这事基本定了';
    else if (p >= 0.55) txt = '大概率会出门';
    else if (p > 0.45) txt = '五五开，看谁先开口';
    else if (p >= 0.25) txt = '悬，多半还是待家里';
    else txt = '别折腾了，在家躺着吧';
    word.textContent = txt;
    word.className = 'verdict-word' + (p < 0.5 ? ' no' : '');
  }

  /* ---------- 归因 ---------- */
  function renderAttrib(x, p) {
    const mean = state.ds.mean;
    const net = state.net;
    const P = state.params;
    const rows = [];

    const ablate = (idx) => {
      const y = x.slice();
      y[idx] = mean[idx];
      return p - net.predict(y);
    };

    rows.push({ label: '小林', v: ablate(0) });
    rows.push({ label: '阿May', v: ablate(1) });
    rows.push({ label: '老王', v: ablate(2) });

    const others = x.slice();
    let best = -1;
    for (let wxs = 0; wxs < 3; wxs++) {
      const y = others.slice();
      y[3] = wxs === 0 ? 1 : 0;
      y[4] = wxs === 1 ? 1 : 0;
      y[5] = wxs === 2 ? 1 : 0;
      best = Math.max(best, net.predict(y));
    }
    rows.push({ label: '天气', v: best - p });

    rows.push({ label: '气温', v: ablate(6) });
    rows.push({ label: '预算', v: ablate(7) });

    let maxAbs = 0.02;
    rows.forEach((r) => (maxAbs = Math.max(maxAbs, Math.abs(r.v))));

    $('attrib').innerHTML = rows.map((r) => {
      const wpc = ((Math.abs(r.v) / maxAbs) * 50).toFixed(1);
      const pos = r.v >= 0;
      const style = pos
        ? 'left:50%;width:' + wpc + '%;background:var(--pos)'
        : 'right:50%;width:' + wpc + '%;background:var(--neg)';
      const sign = r.v >= 0 ? '+' : '−';
      return '<div class="attr-row">' +
        '<span>' + r.label + '</span>' +
        '<div class="attr-bar"><i style="' + style + '"></i></div>' +
        '<b>' + sign + Math.abs(r.v * 100).toFixed(1) + '</b>' +
        '</div>';
    }).join('');
  }

  /* ---------- 节点说明 ---------- */
  const LAYERS = ['输入层', '隐藏层 1', '隐藏层 2', '输出层'];
  const ROLE = ['今天的事实', '找组合线索', '权衡取舍', '拍板'];

  function fmtSign(v) {
    return (v >= 0 ? '+' : '−') + Math.abs(v).toFixed(2);
  }

  function nodeTitle(l, i) {
    if (l === 0) return D.FEATURES[i].label;
    if (l === 3) return '输出';
    return 'H' + l + '·' + (i + 1);
  }

  // 输入层每个点右边的数字，用人类单位显示，而不是 0–1 的编码值
  function inputTexts(x) {
    const out = [];
    out.push(String(Math.round(x[0] * 100)));
    out.push(String(Math.round(x[1] * 100)));
    out.push(String(Math.round(x[2] * 100)));
    out.push(x[3] === 1 ? '1' : '0');
    out.push(x[4] === 1 ? '1' : '0');
    out.push(x[5] === 1 ? '1' : '0');
    out.push(Math.round(x[6] * 43 - 5) + '°');
    out.push((x[7] * 2).toFixed(2));
    return out;
  }

  function inputSay(i) {
    const v = inputTexts(currentInput())[i];
    if (i === 0) return '他自己的意愿分：0 = 死活不想动，100 = 非去不可。今天小林打了 <b>' + v + '</b> 分。';
    if (i === 1) return '阿May 的意愿分，今天 <b>' + v + '</b>。她嘴上说「我都可以」，落到分数上就是这个位置。';
    if (i === 2) return '老王的意愿分，今天 <b>' + v + '</b>。这个数偏低，会通过下一层的「短板门」直接压住整件事。';
    if (i <= 5) {
      const nm = ['晴', '多云', '雨'][i - 3];
      return '天气是个开关：今天是「' + nm + '」就记 1，否则记 0。现在这个开关是 <b>' + v + '</b>，另外两个必然是 0。';
    }
    if (i === 6) return '气温被压到 0–1 之间（−5°C 记 0，38°C 记 1），今天 <b>' + v + '</b>。网络要自己从这个数里摸出「22°C 最舒服」。';
    return '预算充足度 = 手头能花 ÷ 今天大概要花，超过 1 一律按 1 算。现在是 <b>' + v + '</b>。';
  }

  function longSay(l, i, act, p, rows) {
    if (l === 0) return inputSay(i);
    if (l === 3) {
      const d = Math.abs(p - 0.5);
      return '4 个中间概念加起来，过一道 sigmoid 压成 0–1 的概率：<b>' + p.toFixed(2) + '</b>。'
        + '它离 0.5 这条线只差 ' + d.toFixed(2) + '，' + (p >= 0.5 ? '刚刚够到「去」' : '还没够到「去」') + '。'
        + '注意这里输出的不是一个答案，而是「有多想去」的程度。';
    }
    const a = rows[0] ? rows[0].label : '—';
    const b = rows[1] ? rows[1].label : '—';
    if (l === 1) {
      return '它把 <b>' + a + '</b> 和 <b>' + b + '</b> 按权重凑到一起，再过一道闸门（ReLU：负数直接归零），'
        + '现在吐出 <b>' + act.toFixed(2) + '</b>。这个数不对应任何一件具体的事——隐藏层的活儿，'
        + '就是自己发明几个「有用的中间概念」，让最后一层好拍板。';
    }
    return '上一层给的 6 个中间概念，它只听 <b>' + a + '</b>、<b>' + b + '</b> 这几个最重的，'
      + '合成第 <b>' + (i + 1) + '</b> 号结论（' + act.toFixed(2) + '）。'
      + '走到这一层，网络已经不是在「一项一项加分」，而是在掂量哪一头更短。';
  }

  function weightRows(items) {
    let maxAbs = 0.02;
    items.forEach((x) => (maxAbs = Math.max(maxAbs, Math.abs(x.v))));
    return items.map((x) => {
      const wpc = ((Math.abs(x.v) / maxAbs) * 50).toFixed(1);
      const pos = x.v >= 0;
      const style = pos ? 'left:50%;width:' + wpc + '%' : 'right:50%;width:' + wpc + '%';
      return '<div class="nd-row">' +
        '<span>' + x.label + '</span>' +
        '<div class="nd-bar"><i class="' + (pos ? 'p' : 'n') + '" style="' + style + '"></i></div>' +
        '<b class="mono ' + (pos ? 'p' : 'n') + '">' + fmtSign(x.v) + '</b>' +
        '</div>';
    }).join('');
  }

  // 反事实推力：把这个点关掉（输入层换成平均值），概率会掉多少
  function pushOf(x, l, i, p) {
    const base = l === 0 ? state.ds.mean[i] : 0;
    return p - state.net.counterfactual(x, l, i, base);
  }

  function describeNode(l, i) {
    const x = currentInput();
    const f = state.net.forward(x);
    const act = f.acts[l][i];
    const push = l === 3 ? 0 : pushOf(x, l, i, f.out);
    return {
      title: LAYERS[l] + ' · 第 ' + (i + 1) + ' 个',
      sub: nodeTitle(l, i) + ' · 激活 ' + act.toFixed(2) + (l === 3 ? '' : ' · ΔP(去) ' + fmtSign(push)),
      body: l === 0 ? '网络从这里拿到「' + D.FEATURES[i].label + '」。'
        : l === 3 ? '所有线索最后汇到这个点，超过 0.5 就判「去」。'
          : '中间概念，没有日常名字。数字越大，它越「有话要说」。'
    };
  }

  function showNodeInfo(l, i) {
    state.sel = { l: l, i: i };
    renderNodePanel(l, i);
  }

  function hoverNode(l, i) {
    state.sel = { l: l, i: i };
    renderNodePanel(l, i);
  }

  function renderNodePanel(l, i) {
    const net = state.net;
    const x = currentInput();
    const f = net.forward(x);
    const p = f.out;
    const act = f.acts[l][i];
    const contrib = l === 3 ? 0 : pushOf(x, l, i, p);
    const isIn = l === 0, isOut = l === 3;

    let rows, rowsTitle;
    if (isIn) {
      rowsTitle = '它被送去哪里 · 到隐藏层 1 的四条主要连线';
      const W = net.layers[0].W;
      rows = [];
      for (let o = 0; o < W.length; o++) rows.push({ label: 'H1·' + (o + 1), v: W[o][i] });
    } else {
      rowsTitle = isOut ? '它收到的四个中间概念' : '它主要听谁的 · 权重最大的四条入边';
      rows = net.layers[l - 1].W[i].map((v, k) => ({
        label: l === 1 ? D.FEATURES[k].short : 'H' + (l - 1) + '·' + (k + 1),
        v: v
      }));
    }
    rows.sort((a, b) => Math.abs(b.v) - Math.abs(a.v));
    rows = rows.slice(0, 4);

    const metrics = isIn
      ? [['当前值', inputTexts(x)[i], ''], ['换成平均值后 ΔP(去)', fmtSign(contrib), contrib >= 0 ? 'pos' : 'neg']]
      : isOut
        ? [['P(去)', p.toFixed(2), p >= 0.5 ? 'pos' : 'neg'], ['判定', p >= 0.5 ? '去' : '不去', p >= 0.5 ? 'pos' : 'neg']]
        : [['激活值', act.toFixed(2), ''], ['关掉它 · ΔP(去)', fmtSign(contrib), contrib >= 0 ? 'pos' : 'neg']];

    const foot = (net.step === 0 ? '网络还没训练，这里的数字全是随机的。' : '') +
      (isOut
        ? '这是全网络唯一的输出。往左的 4 条线，就是它权衡的全部依据。'
        : 'ΔP(去) 来自反事实实验：把这个点的值换掉重算一遍，看 P(去) 差多少。正数说明它此刻在把判断往上推。');

    $('nodeInfo').innerHTML =
      '<div class="nd-head">' +
        '<div class="nd-id">' +
          '<span class="nd-tag">' + LAYERS[l] + ' · ' + ROLE[l] + '</span>' +
          '<b>' + nodeTitle(l, i) + '</b>' +
        '</div>' +
        '<div class="nd-metrics">' +
          metrics.map((m) => '<div><span>' + m[0] + '</span><b class="mono ' + m[2] + '">' + m[1] + '</b></div>').join('') +
        '</div>' +
      '</div>' +
      '<div class="nd-cols">' +
        '<div class="nd-col">' +
          '<div class="nd-h">' + rowsTitle + '</div>' +
          weightRows(rows) +
        '</div>' +
        '<div class="nd-col">' +
          '<div class="nd-h">所以，这个点是干什么的</div>' +
          '<p class="nd-say">' + longSay(l, i, act, p, rows) + '</p>' +
        '</div>' +
      '</div>' +
      '<div class="nd-foot">' + foot + '</div>';
  }

  function refreshDetail() {
    if (state.sel) renderNodePanel(state.sel.l, state.sel.i);
  }

  /* ---------- 统计 ---------- */
  function syncStats() {
    const net = state.net;
    $('statStep').textContent = net.step;
    const trLoss = state.hist.train[state.hist.train.length - 1];
    const teLoss = state.hist.test[state.hist.test.length - 1];
    $('statLoss').textContent = trLoss ? trLoss.loss.toFixed(3) : '—';
    $('statTestLoss').textContent = teLoss ? teLoss.loss.toFixed(3) : '—';

    if (net.step > 0) {
      const acc = net.accuracy(state.ds.test);
      $('statAcc').textContent = (acc * 100).toFixed(1) + '%';
    } else {
      $('statAcc').textContent = '—';
    }
    V.drawLoss($('lossCanvas'), state.hist);
  }

  function finalize() {
    const net = state.net;
    const acc = net.accuracy(state.ds.test);
    $('scoreNet').textContent = (acc * 100).toFixed(1) + '%';
    V.renderConfusion($('confusion'), net.confusion(state.ds.test));

    let same = 0;
    state.ds.all.forEach((s) => {
      const a = net.predict(s.x) >= 0.5 ? 1 : 0;
      const b = s.p >= 0.5 ? 1 : 0;
      if (a === b) same++;
    });
    $('agreeRate').textContent = ((same / state.ds.all.length) * 100).toFixed(1) + '%';

    $('netStatus').textContent = '训练完成 · ' + net.step + ' 轮 · 测试准确率 ' + (acc * 100).toFixed(1) + '%';
    $('netStatus').className = 'net-status trained';
    $('heatNote').textContent = '这里只画了训练数据真正覆盖的 5–35°C。中段贴得很紧——22°C 那条脊它摸到了，意愿低于三成基本不去也摸到了。';
    $('trainHint').textContent = '训练结束。可以去上面拖动滑杆，看这套参数怎么判今天。';
    $('btnPlay').textContent = '重新训练';
    refreshDetail();
    drawHeatNow();
  }

  /* ---------- 热力图 ---------- */
  function scheduleHeat() {
    clearTimeout(state.heatTimer);
    state.heatTimer = setTimeout(drawHeatNow, 160);
  }

  function drawHeatNow() {
    const P = state.params;
    const ratio = P.avail / P.cost;
    V.drawHeat($('heatCanvas'), {
      net: state.net,
      weather: P.wx,
      ratio: ratio
    });
  }

  /* ---------- 训练循环 ---------- */
  function stepOnce(n) {
    const net = state.net;
    for (let k = 0; k < n; k++) {
      if (net.step >= TOTAL) break;
      const loss = net.trainEpoch(state.ds.train, LR, 0);
      if (net.step % 10 === 0 || net.step === 1) {
        state.hist.train.push({ i: net.step, loss: loss });
      }
      if (net.step % 50 === 0) {
        state.hist.test.push({ i: net.step, loss: net.loss(state.ds.test) });
      }
    }
  }

  function frame() {
    if (!state.playing) return;
    stepOnce(PER_FRAME);
    refreshAll(true);
    syncStats();
    if (state.net.step >= TOTAL) {
      stopTraining();
      finalize();
      return;
    }
    state.raf = requestAnimationFrame(frame);
  }

  function startTraining() {
    if (state.net.step >= TOTAL) {
      resetNet();
    }
    state.playing = true;
    $('btnPlay').textContent = '暂停';
    state.raf = requestAnimationFrame(frame);
  }

  function stopTraining() {
    state.playing = false;
    cancelAnimationFrame(state.raf);
    $('btnPlay').textContent = '继续训练';
  }

  function resetNet() {
    stopTraining();
    state.net.reinit();
    state.hist.train = [{ i: 0, loss: state.net.loss(state.ds.train) }];
    state.hist.test = [{ i: 0, loss: state.net.loss(state.ds.test) }];
    $('btnPlay').textContent = '开始训练';
    $('scoreNet').textContent = '训练后可查看';
    $('agreeRate').textContent = '—';
    $('confusion').innerHTML = '';
    $('netStatus').textContent = '尚未训练 · 权重是随机的';
    $('netStatus').className = 'net-status';
    $('heatNote').textContent = '网络还是随机的，这条边界现在毫无意义——训练后再回来看。';
    $('trainHint').textContent = '点「开始训练」，看损失怎么跌下去。';
    refreshAll();
    syncStats();
  }

  /* ---------- 绑定 ---------- */
  function bindUI() {
    const P = state.params;

    $('btnPlay').addEventListener('click', () => {
      if (state.playing) stopTraining();
      else startTraining();
    });

    $('btnStep').addEventListener('click', () => {
      stopTraining();
      stepOnce(1);
      refreshAll();
      syncStats();
      if (state.net.step >= TOTAL) finalize();
    });

    $('btnFast').addEventListener('click', () => {
      stopTraining();
      $('trainHint').textContent = '正在跑完剩下的轮次……';
      setTimeout(() => {
        stepOnce(TOTAL);
        refreshAll();
        syncStats();
        finalize();
      }, 30);
    });

    $('btnReset').addEventListener('click', resetNet);

    document.querySelectorAll('.tb-btn[data-f]').forEach((b) => {
      b.addEventListener('click', () => {
        document.querySelectorAll('.tb-btn[data-f]').forEach((x) => x.classList.remove('on'));
        b.classList.add('on');
        state.tbl.filter = b.dataset.f;
        state.tbl.page = 0;
        renderTable();
      });
    });

    const prevB = $('samplePrev');
    const nextB = $('sampleNext');
    if (prevB) prevB.addEventListener('click', () => { state.tbl.page--; renderTable(); });
    if (nextB) nextB.addEventListener('click', () => { state.tbl.page++; renderTable(); });

    const allEdgeBox = $('showAllEdges');
    if (allEdgeBox) {
      allEdgeBox.addEventListener('change', () => {
        state.bigNet.setShowAll(allEdgeBox.checked);
      });
    }

    const sliders = [
      ['w0', 'w0v', (v) => v],
      ['w1', 'w1v', (v) => v],
      ['w2', 'w2v', (v) => v],
      ['temp', 'tempv', (v) => v + '°'],
      ['avail', 'availv', (v) => '¥' + v],
      ['cost', 'costv', (v) => '¥' + v]
    ];
    sliders.forEach(([id, outId, fmt]) => {
      const input = $(id);
      const out = $(outId);
      input.addEventListener('input', () => {
        P[id] = Number(input.value);
        out.textContent = fmt(P[id]);
        if (id === 'avail' || id === 'cost') updateRatio();
        refreshAll(true);
      });
      P[id] = Number(input.value);
      out.textContent = fmt(P[id]);
    });

    document.querySelectorAll('.wx-btn').forEach((b) => {
      b.addEventListener('click', () => {
        document.querySelectorAll('.wx-btn').forEach((x) => x.classList.remove('active'));
        b.classList.add('active');
        P.wx = Number(b.dataset.wx);
        refreshAll(true);
      });
    });

    window.addEventListener('resize', () => {
      V.drawLoss($('lossCanvas'), state.hist);
      scheduleHeat();
    });

    updateRatio();
  }

  function updateRatio() {
    const P = state.params;
    $('ratioVal').textContent = (P.avail / P.cost).toFixed(2);
  }

  document.addEventListener('DOMContentLoaded', init);

  /* ---------- 06 梯度检验：解析梯度 vs 中心差分 ---------- */
  let gvSeed = 20261212;

  function sci(v) {
    if (!isFinite(v)) return '—';
    const a = Math.abs(v);
    if (a === 0) return '0';
    if (a >= 1e-2 && a < 1e4) return v.toFixed(4);
    return v.toExponential(3);
  }

  function runGradCheck(seed) {
    const table = $('gvTable');
    const verdict = $('gvVerdict');
    if (!table || !state.ds) return;

    const data = state.ds.train.slice(0, 200);
    const net = new M.Network([8, 6, 4, 1], seed);

    /* 解析梯度：完全走手写的反向传播 */
    const grads = net._makeGrads();
    const lossAcc = { sum: 0 };
    data.forEach((d) => net._accumulate(d.x, d.label, grads, lossAcc));

    const eps = 1e-4;
    const rows = [];
    const picks = [
      [0, 0, 0], [0, 2, 5],
      [1, 1, 0], [1, 3, 4],
      [2, 0, 2]
    ];

    picks.forEach(function (q) {
      const l = q[0], o = q[1], i = q[2];
      const L = net.layers[l];
      const w0 = L.W[o][i];
      L.W[o][i] = w0 + eps;
      const lp = net.loss(data);
      L.W[o][i] = w0 - eps;
      const lm = net.loss(data);
      L.W[o][i] = w0;
      const num = (lp - lm) / (2 * eps);
      const ana = grads[l].W[o][i] / data.length;
      rows.push({ name: 'W' + l + '[' + o + '][' + i + ']', ana: ana, num: num });
    });

    /* 顺手查一个偏置项：偏置没有输入权重打折，最容易写错 */
    (function () {
      const l = 2, o = 0;
      const L = net.layers[l];
      const b0 = L.b[o];
      L.b[o] = b0 + eps;
      const lp = net.loss(data);
      L.b[o] = b0 - eps;
      const lm = net.loss(data);
      L.b[o] = b0;
      rows.push({
        name: 'b' + l + '[' + o + ']',
        ana: grads[l].B[o] / data.length,
        num: (lp - lm) / (2 * eps)
      });
    })();

    let maxErr = 0;
    rows.forEach(function (r) {
      r.err = Math.abs(r.ana - r.num) / Math.max(1e-9, Math.abs(r.ana) + Math.abs(r.num));
      if (r.err > maxErr) maxErr = r.err;
    });

    let html = '<thead><tr><th style="width:110px">参数</th><th style="width:120px">解析梯度</th>' +
      '<th style="width:120px">数值梯度</th><th>相对误差</th></tr></thead><tbody>';
    rows.forEach(function (r) {
      const cls = r.err < 1e-5 ? 'good' : r.err < 1e-3 ? 'ok' : 'bad';
      html += '<tr>' +
        '<td class="name">' + r.name + '</td>' +
        '<td>' + sci(r.ana) + '</td>' +
        '<td>' + sci(r.num) + '</td>' +
        '<td class="err ' + cls + '">' + r.err.toExponential(2) + '</td>' +
        '</tr>';
    });
    table.innerHTML = html + '</tbody>';

    if (verdict) {
      verdict.className = 'gv-verdict ' + (maxErr < 1e-5 ? 'good' : maxErr < 1e-3 ? '' : 'bad');
      verdict.textContent = maxErr < 1e-5
        ? '两种算法一致 · 最大相对误差 ' + maxErr.toExponential(1) + ' → 反向传播是对的'
        : maxErr < 1e-3
          ? '基本一致 · 最大相对误差 ' + maxErr.toExponential(1) + '（多数情况下是 h 取得不够小，或权重接近拐点）'
          : '不一致 · 最大相对误差 ' + maxErr.toExponential(1) + ' → 链式法则某处写错了';
    }
  }

  const gvBtn = $('gvRerun');
  if (gvBtn) {
    gvBtn.addEventListener('click', function () {
      gvSeed = (gvSeed * 1664525 + 1013904223) >>> 0;
      runGradCheck(gvSeed);
    });
  }

  /* init() 自己挂在 DOMContentLoaded 上，谁先谁后不好保证：轮询等数据就位 */
  (function bootGradCheck(tries) {
    if (state.ds) { runGradCheck(gvSeed); return; }
    if (tries > 40) return;
    setTimeout(function () { bootGradCheck(tries + 1); }, 80);
  })(0);

})();
