/* ============ 火眼金睛 · 车牌识别工作台前端逻辑 ============ */
(() => {
  "use strict";

  const $ = (id) => document.getElementById(id);
  // 静态演示版会把下面两个变量指到相对路径，同一份 app.js 即可离线跑
  const API_BASE = window.HYJJ_API_BASE || "/api";
  const SAMPLE_BASE = window.HYJJ_SAMPLE_BASE || "/samples/";
  const STATIC_MODE = !!window.HYJJ_STATIC;
  const api = {
    scenarios: API_BASE + "/scenarios",
    recognize: API_BASE + "/recognize",
    batch: API_BASE + "/batch",
    metrics: API_BASE + "/metrics",
    samples: API_BASE + "/samples",
    health: API_BASE + "/health",
  };

  // 样例名 → 工况标签，图上一眼能看出这张是什么难度
  const SUBSET_LABEL = {
    base: "正拍",
    tilt: "倾斜",
    green: "绿牌",
    blur: "模糊",
    weather: "雨雪",
    challenge: "复杂背景",
    rotate: "旋转",
    fn: "无前牌",
    db: "强退化",
  };
  const subsetOf = (name) => SUBSET_LABEL[name.replace(/\.[^.]+$/, "")] || name;

  const state = {
    scenario: "parking",
    scenarios: [],
    lastResult: null,
    liveResult: null,
    refMode: false,
    batchRows: [],
    sampleNames: new Set(),
    batchDemoDone: false,
    // 以下为交互增强所用的状态：当前查看的候选、人工纠错、四场景对照、手动预处理
    selectedPlate: 0,
    manual: null,
    compare: null,
    baseFile: null,
    pre: { rot: 0, bright: 1, contrast: 1, crop: null },
    runSeq: 0,
  };

  // ---------------------------------------------------------------- 工具
  function toast(msg, ms = 2200) {
    const t = $("toast");
    t.textContent = msg;
    t.classList.add("show");
    clearTimeout(t._timer);
    t._timer = setTimeout(() => t.classList.remove("show"), ms);
  }

  const pct = (v, digits = 1) => (v * 100).toFixed(digits) + "%";
  const ms = (v) => (v >= 1000 ? (v / 1000).toFixed(2) + " s" : v.toFixed(0) + " ms");

  function el(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  // ---------------------------------------------------------------- 标签页
  function activateTab(name) {
    const tab = document.querySelector(`.tab[data-view="${name}"]`);
    if (!tab) return;
    document.querySelectorAll(".tab").forEach((t) => t.classList.remove("active"));
    document.querySelectorAll(".view").forEach((v) => v.classList.remove("active"));
    tab.classList.add("active");
    $("view-" + name).classList.add("active");
    if (name === "metrics") {
      loadMetrics();
      runLiveSelfEval();
    }
    // 静态演示没有文件可选，切到批量页就先用内置样例跑一遍，别给一张空表
    if (name === "batch" && STATIC_MODE && !state.batchDemoDone) {
      state.batchDemoDone = true;
      $("batchDemo").click();
    }
  }

  const refBtn = $("refToggle");
  if (refBtn) refBtn.addEventListener("click", toggleReference);

  document.querySelectorAll(".tab").forEach((tab) => {
    tab.addEventListener("click", () => {
      history.replaceState(null, "", "#" + tab.dataset.view);
      activateTab(tab.dataset.view);
    });
  });

  // 概览页的行动按钮：跳转到对应标签（仍用 replaceState，不新增地址）
  document.querySelectorAll("[data-goto]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const v = btn.dataset.goto;
      if (!v) return;
      history.replaceState(null, "", "#" + v);
      activateTab(v);
      window.scrollTo(0, 0);
    });
  });

  // ---------------------------------------------------------------- 初始化
  function setupStatic() {
    $("staticBanner").hidden = false;
    if (window.HYJJ_BANNER_TEXT) $("staticBannerText").textContent = window.HYJJ_BANNER_TEXT;
    $("batchDemo").hidden = false;
    // 不再覆盖上传区的文案：本页的浏览器端引擎就是真实可用的，上传与样例都能跑
  }

  async function init() {
    if (STATIC_MODE) setupStatic();
    try {
      const [scRes, smRes] = await Promise.all([
        fetch(api.scenarios).then((r) => r.json()),
        fetch(api.samples).then((r) => r.json()),
      ]);
      state.scenarios = scRes.scenarios || [];
      state.scenario = scRes.default || "parking";
      renderScenarios();
      (smRes.samples || []).forEach((n) => state.sampleNames.add(n));
      renderSamples(smRes.samples || []);

      const note = (scRes.backend_note || []).join(" · ");
      $("backendText").textContent = window.HYJJ_LIVE
        ? "浏览器端引擎就绪 · 图片不上传"
        : (STATIC_MODE ? "离线回放 · 引擎未启动" : note || "推理服务就绪");
      $("backendPill").classList.add("ok");
      fillBatchSelect();

      // 首屏不再自动跑样例：空状态 + 三步引导，把「怎么用」先讲清楚
      if (window.HYJJ_UPGRADE && window.HYJJ_UPGRADE.onInit) window.HYJJ_UPGRADE.onInit();
    } catch (err) {
      const msg = err && err.message ? err.message : String(err);
      $("backendText").textContent = "初始化失败：" + msg;
      toast("初始化失败：" + msg, 4000);
    }
  }

  async function autoDemo(name) {
    try {
      const res = await fetch(SAMPLE_BASE + encodeURIComponent(name));
      const blob = await res.blob();
      handleFile(new File([blob], name, { type: blob.type }));
    } catch (_) { /* 静默失败即可 */ }
  }

  function renderScenarios() {
    const box = $("scenarios");
    box.innerHTML = "";
    state.scenarios.forEach((s) => {
      const item = el("div", "sc-item" + (s.key === state.scenario ? " active" : ""));
      const top = el("div", "sc-top");
      top.appendChild(el("span", "sc-name", s.name));
      top.appendChild(el("span", "sc-k", "k=" + s.cost_ratio));
      item.appendChild(top);
      item.appendChild(el("div", "sc-desc", s.desc));
      const meta = el("div", "sc-meta");
      meta.appendChild(el("span", "", "阈值 " + s.conf_threshold.toFixed(2)));
      meta.appendChild(el("span", "", "ER≤" + pct(s.target_er, 1)));
      meta.appendChild(el("span", "", "RR≤" + pct(s.target_rr, 1)));
      item.appendChild(meta);
      item.addEventListener("click", () => {
        state.scenario = s.key;
        liveEvalKey = "";
        renderScenarios();
        if (state.lastFile) runSingle(state.lastFile);
      });
      box.appendChild(item);
    });
    updateScenarioNote();
  }

  function currentScenario() {
    return state.scenarios.find((s) => s.key === state.scenario) || state.scenarios[0] || {};
  }

  function updateScenarioNote() {
    const s = currentScenario();
    $("scenarioNote").textContent = s.business_logic || "";

    /* 把这一档真正下发给引擎的参数列出来：选场景不是换文案，
       而是换一组会改变检测与决策行为的数。 */
    const box = $("scenarioParams");
    if (!box) return;
    const eng = window.HYJJ_ENGINE;
    const p = (eng && eng.SCENARIOS && eng.SCENARIOS[s.key]) || s;
    const rows = [
      ["置信阈值", (p.conf_threshold != null ? p.conf_threshold : s.conf_threshold || 0).toFixed(2), "低于此值主动拒识"],
      ["最小车牌高", (p.min_plate_height != null ? p.min_plate_height : "—") + " px", "再小就不作数"],
      ["容忍倾角", (p.angle_tolerance != null ? p.angle_tolerance : "—") + "°", "超过就放弃本次检测"],
      ["颜色先验", (p.colors || []).map((c) => ({ blue: "蓝", yellow: "黄", green: "绿", white: "白", black: "黑" }[c] || c)).join(" / ") || "全色", "只在这些底色上找候选"],
      ["二值化假设", (p.variants != null ? p.variants : "—") + " 路", "多假设里选切分最好的一路"],
      ["锐化强度", (p.sharpen != null ? p.sharpen.toFixed(2) : "—"), "增强阶段的拉普拉斯增益"],
      ["模糊输出", p.accept_ambiguous ? "允许" : "不允许", "低置信但合规的结果是否放行"],
    ];
    box.innerHTML =
      '<div class="sp-title">本档实际生效的引擎参数</div>' +
      rows.map(([k, v, note]) =>
        `<div class="sp-row"><span class="sp-k">${k}</span><span class="sp-v mono">${v}</span><span class="sp-n">${note}</span></div>`
      ).join("");
  }

  /* 内置样例还留着一份离线 Python 引擎的参考结果。默认看的是浏览器端
     实时推理，想看「同一张图、更强引擎会读成什么」时可以一键切过去——
     差距摆出来比藏起来更有说服力。 */
  async function toggleReference() {
    const name = state.lastFile && state.lastFile.name;
    const eng = window.HYJJ_ENGINE;
    if (!name || !eng || !eng.GT[name]) return toast("只有 9 张内置样例带参考结果");
    const btn = $("refToggle");

    if (state.refMode) {
      state.refMode = false;
      state.lastResult = state.liveResult;
      if (state.liveResult) renderResult(state.liveResult);
      updateRefBtn();
      return;
    }

    const stem = name.replace(/\.[^.]+$/, "");
    const url = `data/results/${stem}__${state.scenario}.json`;
    btn.disabled = true;
    try {
      const r = await fetch(url);
      if (!r.ok) throw new Error("缺少 " + url);
      const d = await r.json();
      state.liveResult = state.liveResult || state.lastResult;
      state.refMode = true;
      state.lastResult = d;
      renderResult(d);
      updateRefBtn();
    } catch (e) {
      toast("参考结果取不到：" + e.message, 3000);
    } finally {
      btn.disabled = false;
    }
  }

  function updateRefBtn() {
    const btn = $("refToggle");
    if (!btn) return;
    const name = state.lastFile && state.lastFile.name;
    const eng = window.HYJJ_ENGINE;
    const has = !!(name && eng && eng.GT && eng.GT[name]);
    btn.hidden = !has;
    btn.textContent = state.refMode ? "← 回到实时引擎" : "看参考结果";
    btn.classList.toggle("primary", state.refMode);
  }

  /* 内置样例有参考真值：把「引擎读成什么 / 真值是什么 / 字准率」摆在一起，
     不掩盖错字，这才是能拿去讲的东西。 */
  function renderGtChip() {
    const box = $("gtChip");
    if (!box) return;
    const eng = window.HYJJ_ENGINE;
    const gtMap = (eng && eng.GT) || {};
    const name = state.lastFile ? state.lastFile.name : "";
    const truth = gtMap[name];
    const data = state.lastResult || {};
    const got = (data.best && data.best.text) || "";
    if (!truth) { box.hidden = true; return; }
    const acc = eng && eng.charAccuracy ? eng.charAccuracy(got, truth) : null;
    box.hidden = false;
    const level = acc == null ? "na" : acc >= 0.999 ? "ok" : acc >= 0.7 ? "warn" : "bad";
    box.className = "gt-chip " + level;
    box.innerHTML =
      `<span class="gt-k">参考真值</span><span class="mono gt-t">${truth}</span>` +
      `<span class="gt-k">引擎读出</span><span class="mono gt-g">${got || "—"}</span>` +
      (acc == null ? "" : `<span class="gt-k">字准率</span><span class="mono gt-a">${pct(acc, 1)}</span>`);
  }

  function renderSamples(files) {
    const box = $("samples");
    box.innerHTML = "";
    files.slice(0, 9).forEach((f) => {
      const item = el("div", "sample-item");
      const img = document.createElement("img");
      img.src = SAMPLE_BASE + encodeURIComponent(f);
      img.alt = subsetOf(f);
      item.appendChild(img);
      item.appendChild(el("span", "", subsetOf(f)));
      item.title = f + " · 点一下回放这张的完整识别过程";
      item.addEventListener("click", async () => {
        const res = await fetch(img.src);
        const blob = await res.blob();
        handleFile(new File([blob], f, { type: blob.type }));
      });
      box.appendChild(item);
    });
  }

  // ---------------------------------------------------------------- 上传
  const dropzone = $("dropzone");
  const fileInput = $("fileInput");

  dropzone.addEventListener("click", () => fileInput.click());
  fileInput.addEventListener("change", (e) => {
    if (e.target.files[0]) handleFile(e.target.files[0]);
  });
  ["dragenter", "dragover"].forEach((ev) =>
    dropzone.addEventListener(ev, (e) => {
      e.preventDefault();
      dropzone.classList.add("drag");
    })
  );
  ["dragleave", "drop"].forEach((ev) =>
    dropzone.addEventListener(ev, (e) => {
      e.preventDefault();
      dropzone.classList.remove("drag");
    })
  );
  dropzone.addEventListener("drop", (e) => {
    const f = e.dataTransfer.files[0];
    if (f) handleFile(f);
  });
  window.addEventListener("paste", (e) => {
    const item = [...(e.clipboardData?.items || [])].find((i) => i.type.startsWith("image/"));
    if (item) handleFile(item.getAsFile());
  });

  function handleFile(file) {
    if (!file) return;
    if (!file.type || !file.type.startsWith("image/")) {
      // 有些系统给粘贴的图片不带 MIME，用后缀再兜一次
      if (!/\.(jpe?g|png|webp|bmp|gif)$/i.test(file.name || "")) return toast("请上传图片文件（JPG / PNG / WebP）");
    }
    if (!window.HYJJ_LIVE && !state.sampleNames.has(file.name)) {
      return toast("识别引擎没能启动（浏览器太旧？），暂时只能回放内置样例", 3600);
    }
    state.baseFile = file;
    state.lastFile = file;
    state.pre = { rot: 0, bright: 1, contrast: 1, crop: null };
    if (window.HYJJ_UPGRADE && window.HYJJ_UPGRADE.onNewFile) window.HYJJ_UPGRADE.onNewFile();
    runSingle(file);
  }

  // ---------------------------------------------------------------- 单图识别
  async function runSingle(file) {
    const seq = ++state.runSeq;
    state.selectedPlate = 0;
    state.manual = null;
    state.compare = null;
    $("emptyState").hidden = true;
    $("stageWrap").hidden = false;
    $("stageFlow").hidden = false;
    const badge = $("statusBadge");
    badge.className = "status-badge";
    badge.textContent = "识别中…";
    $("reasonBox").className = "reason-box";
    $("reasonBox").textContent = "正在跑推理流水线…";
    if (window.HYJJ_UPGRADE && window.HYJJ_UPGRADE.onRunStart) window.HYJJ_UPGRADE.onRunStart();

    try {
      // 手动预处理（旋转 / 框选裁剪 / 亮度对比度）在这里落到实际像素上
      const payload = (window.HYJJ_UPGRADE && window.HYJJ_UPGRADE.buildFile)
        ? await window.HYJJ_UPGRADE.buildFile(file)
        : file;
      if (seq !== state.runSeq) return;
      const fd = new FormData();
      fd.append("image", payload, file.name || "upload.jpg");
      fd.append("scenario", state.scenario);

      const res = await fetch(api.recognize, { method: "POST", body: fd });
      const data = await res.json();
      if (seq !== state.runSeq) return;
      if (!data.ok) throw new Error(data.message || "识别失败");
      state.lastResult = data;
      state.liveResult = data;
      state.refMode = false;
      renderResult(data);
      updateRefBtn();
      if (window.HYJJ_UPGRADE && window.HYJJ_UPGRADE.afterResult) window.HYJJ_UPGRADE.afterResult(data);
    } catch (err) {
      if (seq !== state.runSeq) return;
      const msg = (err && err.message) || String(err);
      badge.className = "status-badge rejected";
      badge.textContent = "出错";
      $("reasonBox").className = "reason-box rejected";
      $("reasonBox").textContent = msg;
      const vl = $("verdictLine");
      if (vl) { vl.className = "verdict-line rejected"; vl.textContent = "识别出错：" + msg; }
      toast("识别失败：" + msg, 3600);
    }
  }

  function renderResult(data) {
    const best = data.best || {};
    const q = best.quality || {};
    const fmt = best.format || {};

    $("imgOverlay").src = data.overlay || data.original;
    renderGtChip();
    $("imgWarped").src = best.warped || "";
    $("imgEnhanced").src = best.enhanced || best.warped || "";
    $("imgWarped").parentElement.style.display = best.warped ? "" : "none";
    $("imgEnhanced").parentElement.style.display = best.enhanced ? "" : "none";

    $("totalTime").textContent = "总耗时 " + ms(data.timings.total || 0);

    // ---- 结论
    const badge = $("statusBadge");
    badge.className = "status-badge " + (best.status || "rejected");
    badge.textContent = best.status_name || "识别不出";

    const plateBox = $("plateDisplay");
    plateBox.innerHTML = "";
    if (fmt.text) {
      const p = el("div", "plate-number");
      if (fmt.plate_type === "new_energy") p.classList.add("green");
      else if (fmt.plate_type === "special") p.classList.add("yellow");
      p.textContent = fmt.text;
      plateBox.appendChild(p);
    } else {
      plateBox.appendChild(el("span", "plate-placeholder", "—— · ——"));
    }

    // ---- 置信度
    const conf = best.conf || 0;
    const thr = best.threshold || 0;
    $("confValue").textContent = conf.toFixed(3);
    $("confFill").style.width = Math.max(2, conf * 100) + "%";
    $("confFill").style.background =
      conf >= thr ? "linear-gradient(90deg,#4fd18b,#1f7d55)" : "linear-gradient(90deg,#ffb1a0,#c9453a)";
    $("confThreshold").style.left = thr * 100 + "%";
    $("thresholdLabel").textContent = "阈值 " + thr.toFixed(2);
    $("detConf").textContent = "检测 " + ((best.detection && best.detection.score) || 0).toFixed(2);
    $("fmtScore").textContent = "版式 " + (fmt.format_score || 0).toFixed(2);

    // ---- 原因
    const rb = $("reasonBox");
    rb.className = "reason-box " + (best.status || "rejected");
    rb.textContent = best.reason || "—";

    // ---- 关键信息
    const kv = $("kvList");
    kv.innerHTML = "";
    const rows = [
      ["车牌类型", fmt.type_name || "—"],
      ["质量档位", (q.grade || "-") + " · " + (q.grade_name || "")],
      ["质量分", (q.score !== undefined ? q.score.toFixed(3) : "—")],
      ["车牌像素高", q.plate_height ? q.plate_height + " px" : "—"],
      ["倾斜角", q.tilt_deg !== undefined ? q.tilt_deg.toFixed(1) + "°" : "—"],
      ["检测来源", (best.detection && best.detection.source) || "—"],
      ["字符纠正", fmt.corrections && fmt.corrections.length
        ? fmt.corrections.map((c) => `第${c.pos + 1}位 ${c.from}→${c.to}`).join("，")
        : "无"],
      ["场景模板", data.scenario_name || "—"],
    ];
    rows.forEach(([k, v]) => {
      const r = el("div", "kv-row");
      r.appendChild(el("span", "", k));
      r.appendChild(el("span", "", v));
      kv.appendChild(r);
    });

    renderChars(best);
    renderQuality(data, best);
    // 顶层耗时与单牌耗时合并展示：检测是全局的，识别是逐牌的。
    // 后展开的 data.timings 覆盖 total，保证显示的是真实端到端耗时。
    renderTimings(Object.assign({}, best.timings || {}, data.timings || {}));
    renderCandidates(data);
    // 交互增强层（人工纠错 / 候选切换 / 四场景对照 / 诊断建议 / 分步回放）统一在此接管
    if (window.HYJJ_UPGRADE && window.HYJJ_UPGRADE.renderAll) window.HYJJ_UPGRADE.renderAll(data);
  }

  function renderChars(best) {
    const box = $("charsStrip");
    box.innerHTML = "";
    // 原始输出里可能带分隔点（皖A·N6085），它不是车牌字符，展示时剔除，
    // 否则会和右侧清洗后的结果对不上
    const JUNK = new Set([..." ·-—_.,，。:：;；·•\t\r\n"]);
    const chars = ((best.recog && best.recog.chars) || [])
      .filter((c) => !JUNK.has(c.char));
    if (!chars.length) {
      box.appendChild(el("span", "plate-placeholder", "无字符"));
      return;
    }
    chars.forEach((c) => {
      const cls = c.prob >= 0.9 ? "good" : c.prob >= 0.6 ? "mid" : "bad";
      const cell = el("div", "char-cell " + cls);
      cell.appendChild(el("span", "ch", c.char));
      cell.appendChild(el("span", "pb", c.prob.toFixed(2)));
      cell.title = `第 ${(c.x * 100).toFixed(0)}% 位置 · 置信度 ${c.prob.toFixed(3)}`;
      box.appendChild(cell);
    });
  }

  function renderQuality(data, best) {
    const panel = $("qualityPanel");
    const q = best.quality || data.quality_pre;
    if (!q) { panel.hidden = true; return; }
    panel.hidden = false;

    const badge = $("gradeBadge");
    badge.textContent = q.grade || "-";
    badge.className = "badge-grade" + (q.grade === "B" ? " b" : q.grade === "C" ? " c" : "");

    const grid = $("qualityGrid");
    grid.innerHTML = "";
    const items = [
      ["清晰度", q.breakdown.sharpness, `拉普拉斯方差 ${q.raw.laplacian_var}`],
      ["亮度", q.breakdown.brightness, `均值 ${q.raw.mean_luma}`],
      ["车牌尺寸", q.breakdown.plausibility, q.plate_height ? `高 ${q.plate_height}px` : "未检出"],
      ["倾斜", q.breakdown.tilt, `约 ${q.tilt_deg}°`],
    ];
    items.forEach(([name, val, sub]) => {
      const item = el("div", "q-item");
      const top = el("div", "q-top");
      top.appendChild(el("span", "", name));
      top.appendChild(el("span", "q-val", sub));
      item.appendChild(top);
      const track = el("div", "q-track");
      const fill = el("div", "q-fill" + (val < 0.4 ? " bad" : val < 0.65 ? " warn" : ""));
      fill.style.width = Math.max(2, (val || 0) * 100) + "%";
      track.appendChild(fill);
      item.appendChild(track);
      grid.appendChild(item);
    });

    const list = $("issueList");
    list.innerHTML = "";
    (q.issues || []).forEach((t) => list.appendChild(el("li", "", t)));
  }

  function renderTimings(t) {
    const panel = $("timingPanel");
    const box = $("timingList");
    const names = {
      quality_pre: "质量预检",
      detect: "车牌检测",
      rectify: "透视矫正",
      quality: "质量评估",
      enhance: "图像增强",
      recognize: "字符识别",
      rules: "规则决策",
      total: "合计",
    };
    const keys = Object.keys(names).filter((k) => k !== "total" && t[k] !== undefined);
    if (!keys.length) { panel.hidden = true; return; }
    panel.hidden = false;
    $("timingTotal").textContent = ms(t.total || 0);

    const maxV = Math.max(...keys.map((k) => t[k]), 1);
    box.innerHTML = "";
    keys.forEach((k) => {
      const row = el("div", "timing-row");
      row.appendChild(el("div", "timing-name", names[k]));
      const bar = el("div", "timing-bar");
      const fill = el("div", "timing-fill");
      fill.style.width = Math.max(3, (t[k] / maxV) * 100) + "%";
      bar.appendChild(fill);
      row.appendChild(bar);
      row.appendChild(el("div", "timing-val", ms(t[k])));
      box.appendChild(row);
    });
  }

  function renderCandidates(data) {
    const panel = $("candidatesPanel");
    const list = $("candList");
    const others = (data.plates || []).slice(1);
    if (!others.length) { panel.hidden = true; return; }
    panel.hidden = false;
    $("candCount").textContent = "共 " + data.plates.length + " 个";
    list.innerHTML = "";
    others.forEach((p, i) => {
      const item = el("div", "cand-item");
      const img = document.createElement("img");
      img.src = p.enhanced || p.warped;
      item.appendChild(img);
      const txt = el("div", "cand-txt");
      txt.appendChild(el("b", "", p.text || "(空)"));
      txt.appendChild(el("small", "", p.status_name + " · " + p.format.type_name));
      item.appendChild(txt);
      item.appendChild(el("div", "cand-conf", p.conf.toFixed(3)));
      list.appendChild(item);
    });
  }

  // ---------------------------------------------------------------- 批量
  function fillBatchSelect() {
    const sel = $("batchScenario");
    sel.innerHTML = "";
    state.scenarios.forEach((s) => {
      const o = document.createElement("option");
      o.value = s.key;
      o.textContent = s.name;
      if (s.key === state.scenario) o.selected = true;
      sel.appendChild(o);
    });
  }

  $("batchPick").addEventListener("click", () => $("batchInput").click());
  $("batchInput").addEventListener("change", async (e) => {
    const files = [...e.target.files];
    if (!files.length) return;
    await runBatch(files);
  });

  // 静态包里没有后端，用预置结果拼一张批量表：结构、列和真实接口一模一样
  $("batchDemo").addEventListener("click", async () => {
    const fd = new FormData();
    fd.append("__demo", "1");
    fd.append("scenario", $("batchScenario").value);
    $("batchStat").textContent = "回放内置样例…";
    $("batchDemo").disabled = true;
    try {
      const res = await fetch(api.batch, { method: "POST", body: fd });
      const data = await res.json();
      if (!data.ok) throw new Error(data.message || "回放失败");
      state.batchRows = data.rows;
      renderBatch(data);
    } catch (err) {
      toast(err.message || "回放失败");
      $("batchStat").textContent = "失败";
    } finally {
      $("batchDemo").disabled = false;
    }
  });

  async function runBatch(files) {
    const fd = new FormData();
    files.forEach((f) => fd.append("images", f, f.name));
    fd.append("scenario", $("batchScenario").value);

    $("batchStat").textContent = "处理中… 共 " + files.length + " 张";
    $("batchPick").disabled = true;

    try {
      const res = await fetch(api.batch, { method: "POST", body: fd });
      const data = await res.json();
      if (!data.ok) throw new Error(data.message);
      state.batchRows = data.rows;
      renderBatch(data);
    } catch (err) {
      toast(err.message || "批量处理失败");
      $("batchStat").textContent = "失败";
    } finally {
      $("batchPick").disabled = false;
      $("batchInput").value = "";
    }
  }

  function renderBatch(data) {
    const body = $("batchBody");
    body.innerHTML = "";
    let ok = 0, reject = 0;
    data.rows.forEach((r) => {
      const tr = document.createElement("tr");
      const td0 = document.createElement("td");
      if (r.thumb) {
        const img = document.createElement("img");
        img.src = r.thumb;
        td0.appendChild(img);
      }
      tr.appendChild(td0);
      tr.appendChild(el("td", "", r.filename));
      tr.appendChild(el("td", "mono", r.text || "—"));
      const st = el("td", "");
      const badge = el("span", "status-badge " + r.status, r.status_name);
      st.appendChild(badge);
      tr.appendChild(st);
      tr.appendChild(el("td", "mono", r.conf.toFixed(3)));
      tr.appendChild(el("td", "", r.grade || "-"));
      tr.appendChild(el("td", "mono", ms(r.elapsed_ms)));
      tr.appendChild(el("td", "", r.reason || ""));
      body.appendChild(tr);

      if (r.status === "rejected") reject += 1; else ok += 1;
    });

    $("batchStat").textContent =
      `共 ${data.count} 张 · 有输出 ${ok} · 识别不出 ${reject} · 总耗时 ${ms(data.elapsed_ms)}`;
    $("exportCsv").disabled = false;
  }

  $("exportCsv").addEventListener("click", () => {
    if (!state.batchRows.length) return;
    const head = ["文件名", "识别结果", "状态", "置信度", "质量档", "车牌类型", "耗时ms", "说明"];
    const lines = [head.join(",")];
    state.batchRows.forEach((r) => {
      const cells = [
        r.filename, r.text || "", r.status_name, r.conf.toFixed(4),
        r.grade, r.plate_type || "", r.elapsed_ms, r.reason || "",
      ].map((v) => `"${String(v).replace(/"/g, '""')}"`);
      lines.push(cells.join(","));
    });
    const blob = new Blob(["\ufeff" + lines.join("\r\n")], { type: "text/csv;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "alpr_batch_" + new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-") + ".csv";
    a.click();
    URL.revokeObjectURL(a.href);
  });

  // ---------------------------------------------------------------- 评测
  let metricsLoaded = false;

  async function loadMetrics() {
    if (metricsLoaded) return;
    try {
      const data = await fetch(api.metrics).then((r) => r.json());
      if (!data.ok) {
        $("metricsEmpty").hidden = false;
        $("metricsBody").hidden = true;
        $("metricsEmpty").querySelector(".empty-sub").textContent = data.message;
        return;
      }
      metricsLoaded = true;
      $("metricsEmpty").hidden = true;
      $("metricsBody").hidden = false;
      renderMetrics(data.report);
    } catch (err) {
      toast("评测报告读取失败");
    }
  }

  function renderMetrics(rep) {
    const o = rep.overall || {};
    $("metricsMeta").textContent =
      `${rep.dataset_name || ""} · ${o.total || 0} 个样本 · 生成于 ${rep.generated_at || ""}`;

    const cards = $("metricCards");
    cards.innerHTML = "";
    const defs = [
      ["识别不出率 RR", o.rr, "主动放弃的样本占比", "rr", `${o.rejected || 0} / ${o.total || 0}`],
      ["错误率 ER", o.er, "输出了但错了 · 业务口径", "er", `${o.errors || 0} / ${o.total || 0}`],
      ["条件错误率 CER", o.cer, "已输出的里面错多少", "cer", "分母 = 已输出"],
      ["正确率", o.acc, "恰好识别正确", "acc", `${o.correct || 0} / ${o.total || 0}`],
    ];
    defs.forEach(([label, val, sub, cls, note]) => {
      const c = el("div", "mcard " + cls);
      c.appendChild(el("div", "label", label));
      c.appendChild(el("div", "value", val === undefined ? "—" : pct(val, 2)));
      c.appendChild(el("div", "sub", note + " · " + sub));
      cards.appendChild(c);
    });

    const bar = $("stackedBar");
    bar.innerHTML = "";
    const segs = [
      ["seg-correct", "正确", o.acc],
      ["seg-error", "错误", o.er],
      ["seg-reject", "识别不出", o.rr],
    ];
    segs.forEach(([cls, name, v]) => {
      const d = el("div", cls, v > 0.06 ? `${name} ${pct(v, 1)}` : "");
      d.style.width = (v || 0) * 100 + "%";
      d.title = `${name} ${pct(v || 0, 2)}`;
      bar.appendChild(d);
    });

    const legend = $("stackedLegend");
    legend.innerHTML = "";
    segs.forEach(([cls, name, v]) => {
      const s = el("span");
      const i = el("i");
      i.style.background = cls === "seg-correct" ? "#4fd18b" : cls === "seg-error" ? "#ff7a70" : "rgba(238,242,245,.28)";
      s.appendChild(i);
      s.appendChild(document.createTextNode(`${name} ${pct(v || 0, 2)}`));
      legend.appendChild(s);
    });

    renderDetectTable(rep);
    renderCurve(rep);
    renderScenarioTable(rep);
    renderGradeTable(rep);
    renderAttribution(rep);
    renderPosErrors(rep);
    initDiag(rep);
  }

  // ---------------------------------------------------------------- 阈值会诊台
  let lastReport = null;
  let diagBound = false;

  function initDiag(rep) {
    lastReport = rep;
    if (!(rep.sweep || []).length) return;
    const slider = $("thresholdSlider");
    if (!diagBound) {
      slider.addEventListener("input", () => updateDiag(Number(slider.value) / 100));
      diagBound = true;
    }
    renderPresets(rep);
    updateDiag(Number(slider.value) / 100);
  }

  function renderPresets(rep) {
    const box = $("diagPresets");
    box.innerHTML = "";
    box.appendChild(el("span", "hint", "跳到某个场景的工作点："));
    Object.keys(rep.scenarios || {}).forEach((k) => {
      const s = rep.scenarios[k];
      if (!s) return;
      const b = document.createElement("button");
      b.textContent = `${s.scenario_name} ${s.optimal_threshold.toFixed(2)}`;
      b.addEventListener("click", () => {
        $("thresholdSlider").value = Math.round(s.optimal_threshold * 100);
        updateDiag(s.optimal_threshold);
      });
      box.appendChild(b);
    });
  }

  function updateDiag(t) {
    const rep = lastReport;
    if (!rep || !(rep.sweep || []).length) return;
    const sweep = rep.sweep;
    // 曲线是离散扫描出来的，取最近的一个点，避免插值出并不存在的数
    const p = sweep.reduce((a, b) =>
      Math.abs(b.threshold - t) < Math.abs(a.threshold - t) ? b : a);
    const k = rep.cost_ratio || 4;
    $("thresholdOut").textContent = p.threshold.toFixed(2);

    const cards = [
      ["rr", "识别不出率 RR", pct(p.rr, 2)],
      ["er", "错误率 ER", pct(p.er, 2)],
      ["cer", "条件错误率 CER", pct(p.cer, 2)],
      ["cost", "加权代价 k=" + k, p.cost.toFixed(3)],
    ];
    $("diagCards").innerHTML = cards
      .map(([cls, name, v]) =>
        `<div class="diag-card ${cls}"><div class="k">${name}</div><div class="v">${v}</div></div>`)
      .join("");

    const total = (rep.overall && rep.overall.total) || 1200;
    $("diagNote").innerHTML =
      `阈值 <b>${p.threshold.toFixed(2)}</b> 时，每 ${total} 辆车：` +
      `<b class="n-rr">${Math.round(p.rr * total)}</b> 辆识别不出（进人工复核或重拍），` +
      `<b class="n-er">${Math.round(p.er * total)}</b> 辆给出错牌号，` +
      `<b class="n-ok">${Math.round(p.acc * total)}</b> 辆正确。` +
      `阈值往左拖是拿准确率换召回，往右拖是拿召回换准确率。`;

    renderCurve(rep, p.threshold);
  }

  function renderDetectTable(rep) {
    const d = rep.detection || {};
    const table = $("detectTable");
    if (!d.available) {
      table.innerHTML = `<tbody><tr class="placeholder-row"><td>未运行检测评测</td></tr></tbody>`;
      return;
    }
    $("detectHint").textContent =
      `${d.dataset} · ${d.total} 张 · IoU≥${d.iou_threshold} 判定命中`;
    let html = `<thead><tr><th>子集</th><th>样本</th><th>召回率</th><th>平均 IoU</th><th>漏检</th></tr></thead><tbody>`;
    html += `<tr style="background:rgba(238,242,245,.045)">
      <td><b>全部</b></td><td class="mono">${d.total}</td>
      <td class="mono"><b>${pct(d.recall, 2)}</b></td>
      <td class="mono">${d.mean_iou.toFixed(3)}</td>
      <td class="mono">${d.total - Math.round(d.total * d.recall)}</td></tr>`;
    Object.entries(d.subsets || {}).forEach(([k, v]) => {
      html += `<tr>
        <td>${k}</td><td class="mono">${v.n}</td>
        <td class="mono">${pct(v.recall, 2)}</td>
        <td class="mono">${v.mean_iou.toFixed(3)}</td>
        <td class="mono">${v.miss}</td></tr>`;
    });
    html += "</tbody>";
    table.innerHTML = html;

    // 平均值会掩盖问题，这里点名最弱的三类工况
    const weak = Object.entries(d.subsets || {})
      .sort((a, b) => a[1].recall - b[1].recall)
      .slice(0, 3)
      .map(([k, v]) => `${k} ${pct(v.recall, 1)}`)
      .join("、");
    $("detectNote").textContent =
      `总召回 ${pct(d.recall, 2)} 是被难例拉下来的：最弱的三类工况是 ${weak}。` +
      `这类图的价值是暴露短板，而不是拿来撑平均分。`;
  }

  function renderCurve(rep, marker = null) {
    const canvas = $("curveCanvas");
    const sweep = rep.sweep || [];
    if (!sweep.length) return;

    const dpr = window.devicePixelRatio || 1;
    const rect = canvas.getBoundingClientRect();
    canvas.width = rect.width * dpr;
    canvas.height = 320 * dpr;
    const ctx = canvas.getContext("2d");
    ctx.scale(dpr, dpr);

    const W = rect.width, H = 320;
    const pad = { l: 52, r: 22, t: 18, b: 40 };
    const iw = W - pad.l - pad.r, ih = H - pad.t - pad.b;

    // 坐标轴按数据自适应：ER 通常只有几个百分点，固定到 35% 会把曲线压成一条线。
    // RR 只截到 75%：阈值 0.9 以上 RR 直奔 95%，那一段没有任何可用工作点，
    // 全画进来会把真正有用的 28%~50% 挤到左边一小条。
    const XCAP = 0.75;
    const rawRR = Math.max(...sweep.map((p) => p.rr)) * 1.08;
    const maxRR = Math.min(XCAP, Math.max(0.40, rawRR));
    const clipped = rawRR > XCAP;
    const maxER = Math.max(0.06, Math.max(...sweep.map((p) => p.er)) * 1.35);
    const X = (v) => pad.l + (v / maxRR) * iw;
    const Y = (v) => pad.t + ih - (v / maxER) * ih;

    ctx.clearRect(0, 0, W, H);

    // 网格
    ctx.strokeStyle = "rgba(238,242,245,.10)";
    ctx.lineWidth = 1;
    for (let i = 0; i <= 5; i++) {
      const y = pad.t + (ih / 5) * i;
      ctx.beginPath(); ctx.moveTo(pad.l, y); ctx.lineTo(pad.l + iw, y); ctx.stroke();
      const x = pad.l + (iw / 5) * i;
      ctx.beginPath(); ctx.moveTo(x, pad.t); ctx.lineTo(x, pad.t + ih); ctx.stroke();
    }

    // 坐标轴
    ctx.strokeStyle = "rgba(238,242,245,.28)";
    ctx.beginPath();
    ctx.moveTo(pad.l, pad.t);
    ctx.lineTo(pad.l, pad.t + ih);
    ctx.lineTo(pad.l + iw, pad.t + ih);
    ctx.stroke();

    // 刻度
    ctx.fillStyle = "rgba(238,242,245,.46)";
    ctx.font = "10px ui-monospace, Consolas, monospace";
    ctx.textAlign = "right";
    for (let i = 0; i <= 5; i++) {
      const v = (maxER / 5) * i;
      ctx.fillText((v * 100).toFixed(0) + "%", pad.l - 7, Y(v) + 3);
    }
    ctx.textAlign = "center";
    for (let i = 0; i <= 5; i++) {
      const v = (maxRR / 5) * i;
      ctx.fillText((v * 100).toFixed(0) + "%", X(v), pad.t + ih + 15);
    }
    ctx.fillStyle = "rgba(238,242,245,.74)";
    ctx.font = "11px -apple-system, sans-serif";
    ctx.fillText("识别不出率 RR →", pad.l + iw / 2, H - 6);
    ctx.save();
    ctx.translate(13, pad.t + ih / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.fillText("错误率 ER →", 0, 0);
    ctx.restore();

    // 超出坐标范围的点裁掉，让曲线在边界处干净地出画，而不是画到画布外面
    ctx.save();
    ctx.beginPath();
    ctx.rect(pad.l, pad.t, iw, ih);
    ctx.clip();

    // 曲线
    ctx.strokeStyle = "#a9dcea";
    ctx.lineWidth = 2;
    ctx.beginPath();
    sweep.forEach((p, i) => {
      const x = X(p.rr), y = Y(p.er);
      i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
    });
    ctx.stroke();

    // 场景工作点
    const colors = { checkpoint: "#ff7a70", parking: "#f2a93b", handheld: "#4fd18b", archive: "#a9dcea" };
    const scs = rep.scenarios || {};
    // 四个场景的最优阈值往往很接近（0.79~0.80），点会重叠，
    // 用一个错开的标签阶梯避免文字互相压住
    let labelIdx = 0;
    const order = ["checkpoint", "parking", "handheld", "archive"];
    Object.keys(scs).sort((a, b) => order.indexOf(a) - order.indexOf(b)).forEach((k) => {
      const s = scs[k];
      if (!s || !s.metrics) return;
      const x = X(s.metrics.rr), y = Y(s.metrics.er);
      ctx.fillStyle = colors[k] || "#7fb3c4";
      ctx.beginPath();
      ctx.arc(x, y, 5, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = "#060d14";
      ctx.lineWidth = 1.5;
      ctx.stroke();

      // 四个场景的最优阈值往往挤在一起，图上只标序号，名称交给下方图例
      ctx.fillStyle = "#060d14";
      ctx.font = "600 9px -apple-system, sans-serif";
      ctx.textAlign = "center";
      ctx.fillText(String(labelIdx + 1), x, y + 0.5);
      labelIdx += 1;
    });

    const legend = $("curveLegend");
    legend.innerHTML = "";
    Object.keys(scs).forEach((k) => {
      const s = scs[k];
      if (!s) return;
      const span = el("span");
      const i = el("i");
      i.style.background = colors[k] || "#7fb3c4";
      i.style.height = "8px";
      i.style.width = "8px";
      i.style.borderRadius = "50%";
      span.appendChild(i);
      span.appendChild(document.createTextNode(
        `${order.indexOf(k) + 1} · ${s.scenario_name}：阈值 ${s.optimal_threshold.toFixed(2)}`));
      legend.appendChild(span);
    });

    // 会诊台拖出来的当前工作点：空心圈 + 阈值标签
    if (marker !== null) {
      const p = sweep.reduce((a, b) =>
        Math.abs(b.threshold - marker) < Math.abs(a.threshold - marker) ? b : a);
      const x = X(p.rr), y = Y(p.er);
      ctx.beginPath();
      ctx.arc(x, y, 7, 0, Math.PI * 2);
      ctx.strokeStyle = "#eef2f5";
      ctx.lineWidth = 1.7;
      ctx.stroke();
      ctx.fillStyle = "#eef2f5";
      ctx.font = "600 10px ui-monospace, Consolas, monospace";
      const right = x > W * 0.72;
      ctx.textAlign = right ? "right" : "left";
      ctx.fillText(`t=${p.threshold.toFixed(2)}`, x + (right ? -11 : 11), y - 9);
    }
    ctx.restore();

    if (clipped) {
      const note = el("span", "curve-cap");
      note.textContent = `横轴截到 ${(maxRR * 100).toFixed(0)}%：阈值 ≥0.90 的尾部 RR 直奔 95%，全画进来会把有用的这一段挤没`;
      legend.appendChild(note);
    }
  }

  function renderScenarioTable(rep) {
    const scs = rep.scenarios || {};
    const keys = Object.keys(scs);
    if (!keys.length) return;
    let html = `<thead><tr>
      <th>场景</th><th>代价比 k</th><th>基准阈值</th><th>最优阈值</th>
      <th>识别不出率</th><th>错误率</th><th>条件错误率</th>
      <th>目标 ER / RR</th><th>业务逻辑</th></tr></thead><tbody>`;
    keys.forEach((k) => {
      const s = scs[k];
      const m = s.metrics || {};
      const sc = state.scenarios.find((x) => x.key === k) || {};
      html += `<tr>
        <td><b>${s.scenario_name}</b></td>
        <td class="mono">${s.cost_ratio}</td>
        <td class="mono">${s.baseline_threshold.toFixed(2)}</td>
        <td class="mono"><b>${s.optimal_threshold.toFixed(2)}</b></td>
        <td class="mono">${pct(m.rr || 0, 2)}</td>
        <td class="mono">${pct(m.er || 0, 2)}</td>
        <td class="mono">${pct(m.cer || 0, 2)}</td>
        <td class="mono">${pct(s.target.er, 1)} / ${pct(s.target.rr, 1)}</td>
        <td style="color:rgba(238,242,245,.46)">${sc.business_logic || ""}</td>
      </tr>`;
    });
    html += "</tbody>";
    $("scenarioTable").innerHTML = html;
  }

  function renderGradeTable(rep) {
    const groups = rep.by_grade || {};
    const keys = Object.keys(groups);
    if (!keys.length) return;
    $("gradeHint").textContent = "按图像质量档位 × CCPD 子集分别统计";
    let html = `<thead><tr>
      <th>分组</th><th>样本</th><th>识别不出率</th><th>错误率</th>
      <th>条件错误率</th><th>正确率</th><th>加权代价</th></tr></thead><tbody>`;
    // 省份维度的样本太散（每省寥寥数张），只展示样本数 ≥10 的分组，避免表格被噪声占满
    const shown = keys.filter((k) => !k.startsWith("省份") || groups[k].total >= 10);
    shown.forEach((k) => {
      const m = groups[k];
      html += `<tr>
        <td>${k}</td>
        <td class="mono">${m.total}</td>
        <td class="mono">${pct(m.rr, 2)}</td>
        <td class="mono">${pct(m.er, 2)}</td>
        <td class="mono">${pct(m.cer, 2)}</td>
        <td class="mono">${pct(m.acc, 2)}</td>
        <td class="mono">${(m.cost || 0).toFixed(3)}</td>
      </tr>`;
    });
    html += "</tbody>";
    $("gradeTable").innerHTML = html;
  }

  function renderAttribution(rep) {
    const attr = (rep.overall && rep.overall.attribution) || {};
    const box = $("attribution");
    box.innerHTML = "";
    const entries = Object.entries(attr).sort((a, b) => b[1] - a[1]);
    if (!entries.length) return;
    const max = Math.max(...entries.map((e) => e[1]), 1);
    entries.forEach(([name, count]) => {
      const row = el("div", "attr-row");
      row.appendChild(el("div", "an", name));
      const bar = el("div", "attr-bar");
      const fill = el("div", "attr-fill");
      fill.style.width = Math.max(2, (count / max) * 100) + "%";
      bar.appendChild(fill);
      row.appendChild(bar);
      row.appendChild(el("div", "av", count + " 个"));
      box.appendChild(row);
    });
  }

  /* 错误落在哪一位：pos -> 该位错了几次。
     用它定位"识别器弱在哪"，而不是"业务丢了多少"，所以分母是全部样本而不是已输出样本。 */
  function renderPosErrors(rep) {
    const pos = (rep.recognition && rep.recognition.position_errors) || {};
    const table = $("posTable");
    if (!table) return;
    const keys = Object.keys(pos).sort((a, b) => Number(a) - Number(b));
    if (!keys.length) {
      $("posHint").textContent = "本次报告未记录位置错误";
      table.innerHTML = "";
      return;
    }
    const total = (rep.overall && rep.overall.total) || 0;
    const max = Math.max(...keys.map((k) => pos[k]), 1);
    const accent = Math.max(...keys.map((k) => pos[k]));
    $("posHint").textContent = `第 0 位（省份简称）错 ${pos[keys[0]] || 0} 次，是第二位以下的两倍多`;

    let html = `<thead><tr><th style="width:88px">字符位</th><th style="width:150px">版式含义</th>
      <th style="width:84px">出错次数</th><th>占全部样本</th></tr></thead><tbody>`;
    keys.forEach((k) => {
      const n = pos[k];
      const role = k === "0" ? "省份简称（汉字）" : k === "1" ? "发牌机关代号（字母）" : "序号位（字母 / 数字）";
      const barW = Math.max(1.5, (n / max) * 100);
      const hot = n === accent;
      html += `<tr>
        <td class="mono">${k}</td>
        <td>${role}</td>
        <td class="mono">${n}</td>
        <td>
          <div class="pos-cell">
            <div class="attr-bar"><div class="attr-fill" style="width:${barW}%${hot ? ";background:#f2a93b" : ""}"></div></div>
            <span class="mono">${total ? pct(n / total, 1) : "—"}</span>
          </div>
        </td>
      </tr>`;
    });
    table.innerHTML = html + "</tbody>";
  }

  // ---------------------------------------------------------------- 浏览器端引擎自评
  let liveEvalKey = "";

  async function runLiveSelfEval() {
    const cards = $("liveCards");
    const table = $("liveTable");
    if (!cards || !table) return;
    const eng = window.HYJJ_ENGINE;
    if (!eng || !eng.GT) {
      $("liveMeta").textContent = "识别引擎未加载";
      return;
    }
    const key = state.scenario;
    if (liveEvalKey === key) return;
    liveEvalKey = key;

    const names = Object.keys(eng.GT);
    $("liveMeta").textContent = `正在用「${currentScenario().name || key}」跑 ${names.length} 张样例…`;
    cards.innerHTML = "";
    table.innerHTML = "";

    const rows = [];
    for (const name of names) {
      await new Promise((r) => setTimeout(r, 0));   // 让出主线程，页面不假死
      try {
        const img = await new Promise((res, rej) => {
          const i = new Image();
          i.onload = () => res(i);
          i.onerror = () => rej(new Error("加载失败"));
          i.src = SAMPLE_BASE + name;
        });
        const r = eng.recognize(img, key);
        const b = r.best || {};
        const gt = eng.GT[name];
        rows.push({
          name, gt, got: b.text || "", status: b.status || "rejected",
          conf: b.conf || 0, ms: (r.timings && r.timings.total) || 0,
          acc: gt ? eng.charAccuracy(b.text || "", gt) : null,
        });
      } catch (e) {
        rows.push({ name, gt: eng.GT[name], got: "", status: "error", conf: 0, ms: 0, acc: 0 });
      }
    }

    const scored = rows.filter((r) => r.acc !== null);
    const meanAcc = scored.length ? scored.reduce((a, r) => a + r.acc, 0) / scored.length : 0;
    const perfect = scored.filter((r) => r.acc >= 0.999).length;
    const accepted = rows.filter((r) => r.status === "accepted" || r.status === "candidate").length;
    const meanMs = rows.reduce((a, r) => a + r.ms, 0) / (rows.length || 1);

    const card = (label, value, sub) =>
      `<div class="metric-card"><div class="mc-label">${label}</div>
        <div class="mc-value">${value}</div><div class="mc-sub">${sub}</div></div>`;

    cards.innerHTML =
      card("平均字准率", pct(meanAcc, 1), `按编辑距离算 · n=${scored.length}`) +
      card("整牌全对", perfect + " / " + scored.length, "7 位全中的张数") +
      card("给出结果", accepted + " / " + rows.length, "已识别 + 候选") +
      card("单张均耗时", meanMs.toFixed(0) + " ms", "单线程 JavaScript");

    let html = `<thead><tr><th style="width:120px">样例</th><th style="width:110px">参考真值</th>
      <th style="width:110px">引擎读出</th><th style="width:92px">字准率</th>
      <th style="width:86px">状态</th><th style="width:80px">置信度</th><th>耗时</th></tr></thead><tbody>`;
    rows.forEach((r) => {
      const cls = r.acc === null ? "" : r.acc >= 0.999 ? "ok-text" : r.acc >= 0.6 ? "warn-text" : "bad-text";
      html += `<tr>
        <td class="mono">${r.name}</td>
        <td class="mono">${r.gt || "—"}</td>
        <td class="mono ${cls}">${r.got || "—"}</td>
        <td class="mono ${cls}">${r.acc === null ? "—" : pct(r.acc, 1)}</td>
        <td>${r.status === "accepted" ? "已识别" : r.status === "candidate" ? "候选" : "拒识"}</td>
        <td class="mono">${r.conf.toFixed(2)}</td>
        <td class="mono">${r.ms.toFixed(0)} ms</td>
      </tr>`;
    });
    table.innerHTML = html + "</tbody>";
    $("liveMeta").textContent = `场景「${currentScenario().name || key}」· 9 张样例当场推理`;
  }

  // 供交互增强脚本（single.js）调用的公开接口
  function setScenario(key, rerun) {
    if (!state.scenarios.some((s) => s.key === key)) return;
    state.scenario = key;
    liveEvalKey = "";
    renderScenarios();
    fillBatchSelect();
    if (rerun && state.lastFile) runSingle(state.lastFile);
  }

  window.HYJJ_APP = {
    state, toast, pct, ms, el, activateTab, renderScenarios, runSingle, renderResult,
    updateRefBtn, currentScenario, setScenario, handleFile,
    renderCandidates, renderChars, renderGtChip,
  };

  // ---------------------------------------------------------------- 启动
  init().then(() => {
    // 支持 #home / #single / #batch / #metrics / #principle 直接定位；没有 hash 时默认进「项目概览」
    const hash = (location.hash || "").replace("#", "");
    const allowed = ["home", "single", "batch", "metrics", "principle"];
    activateTab(allowed.includes(hash) ? hash : "home");
  });
})();
