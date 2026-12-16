/* ============ 火眼金睛 · 单图页交互增强层 ============
 * 在 app.js 渲染完基础结果之后接管右侧结论区与识别过程区，提供：
 *   A 分步回放（检测 → 扶正 → 增强 → 切字）
 *   B 字符人工纠错（点任意一位换字，版式 / 置信度 / 结论当场重算）
 *   C 四场景对照（同一张图在四个工作点下的结论并排看）
 *   D 手动预处理（旋转 / 框选车牌 / 亮度对比度，再重新识别）
 *   E 多候选点选（点候选切换查看）
 *   F 拒识诊断建议卡（差在哪、下一步怎么办）
 */
(function () {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const APP = () => window.HYJJ_APP;
  const ENG = () => window.HYJJ_ENGINE || {};
  const JUNK = new Set([..." ·-—_.,，。:：;；·•\t\r\n"]);

  const PROVINCE = "京津沪渝冀豫云辽黑湘皖鲁新苏浙赣鄂桂甘晋蒙陕吉闽贵粤青藏川宁琼";
  const EMBASSY = "使领";
  const SUFFIX = "学警挂港澳";
  const LETTERS = "ABCDEFGHJKLMNPQRSTUVWXYZ";
  const DIGITS = "0123456789";
  const ALNUM = LETTERS + DIGITS;
  const POS0 = PROVINCE + EMBASSY;

  const SRC_NAME = {
    edge: "边缘兜底", white: "白牌先验", blue: "蓝牌先验", yellow: "黄牌先验", green: "绿牌先验",
    "color-blue": "蓝牌先验", "color-yellow": "黄牌先验", "color-green": "绿牌先验", "color-white": "白牌先验",
    yolo: "YOLO 检测（离线引擎）", db: "DB 文本检测（离线引擎）", color: "颜色先验（离线引擎）",
  };

  let step = 1;
  let playTimer = null;
  let preImg = null;
  let preImgName = "";
  let preLayout = null;
  let drag = null;
  let rafPending = false;
  let chooserPos = -1;

  /* ------------------------------------------------------------ 工具 */
  function mk(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
  }
  function fmt2(v) { return (Math.round(v * 100) / 100).toFixed(2); }
  function fmt3(v) { return (Math.round(v * 1000) / 1000).toFixed(3); }
  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  }

  function engScenario(key) {
    const e = ENG();
    return (e.SCENARIOS && e.SCENARIOS[key]) || {
      conf_threshold: 0.84, min_plate_height: 24, accept_ambiguous: false, variants: 2, sharpen: 0.5,
    };
  }
  function scenarioMeta(key) {
    const s = APP().state;
    return s.scenarios.find((x) => x.key === key) || { key, name: key, conf_threshold: engScenario(key).conf_threshold };
  }
  function plateList(data) {
    if (data && Array.isArray(data.plates) && data.plates.length) return data.plates;
    return data && data.best ? [data.best] : [];
  }
  function currentIdx(data) {
    const list = plateList(data);
    const s = APP().state;
    return Math.min(Math.max(0, s.selectedPlate || 0), Math.max(0, list.length - 1));
  }

  /* 把一个候选的字符列表摊平成可编辑的格子。位数与版式文本对不上时以文本为准补全。 */
  function baseCells(base) {
    const rec = base.recog || {};
    const raw = (rec.chars || []).filter((c) => c && c.char && !JUNK.has(c.char));
    const text = (base.format && base.format.text) || base.text || "";
    if (raw.length && raw.map((c) => c.char).join("").length === text.length) {
      return text.split("").map((ch, i) => {
        const c = raw[i];
        return { char: ch, orig: ch, prob: c.prob != null ? c.prob : 0.5, alts: c.alts || [], edited: false };
      });
    }
    if (text) {
      return text.split("").map((ch, i) => {
        const c = raw[i] || {};
        return { char: ch, orig: ch, prob: c.prob != null ? c.prob : 0.5, alts: c.alts || [], edited: false };
      });
    }
    return [];
  }

  /* 有效结果：融合「当前选中候选 + 人工修正」，重算版式分、置信度与结论 */
  function effective(data) {
    const s = APP().state;
    const list = plateList(data);
    const idx = currentIdx(data);
    const base = list[idx] || {};
    const cells = (s.manual && s.manual.idx === idx && s.manual.cells) ? s.manual.cells : baseCells(base);
    const sc = engScenario(s.scenario);
    const thr = base.threshold != null ? base.threshold : (sc.conf_threshold != null ? sc.conf_threshold : 0.84);
    const text = cells.map((c) => c.char).join("");
    const edited = cells.some((c) => c.edited);
    const e = ENG();
    let fmt = null;
    if (e.checkFormat && text) fmt = e.checkFormat(text);
    const fmtText = fmt ? fmt.text : text;
    let disp = cells;
    if (fmtText && fmtText.length === cells.length) {
      disp = cells.map((c, i) => Object.assign({}, c, { char: fmtText[i] }));
    }
    const fmtBase = (base.format && base.format.format_score != null) ? base.format.format_score : null;
    const fmtOld = fmtBase != null ? fmtBase : (fmt ? fmt.format_score : 0);
    const fmtScore = (!edited && fmtBase != null) ? fmtBase : (fmt ? fmt.format_score : 0);
    const oldMean = (base.recog && base.recog.conf_mean != null)
      ? base.recog.conf_mean
      : (cells.length ? cells.reduce((a, c) => a + c.prob, 0) / cells.length : 0);
    const newMean = cells.length
      ? cells.reduce((a, c) => a + (c.edited ? 1 : c.prob), 0) / cells.length
      : 0;
    let conf = (base.conf || 0) + 0.46 * (newMean - oldMean) + 0.16 * (fmtScore - fmtOld);
    conf = Math.max(0, Math.min(0.995, conf));
    // 未做人工修正时，置信度与版式分必须与引擎原始输出完全一致，不能有舍入漂移
    if (!edited) conf = base.conf || 0;

    const minH = sc.min_plate_height != null ? sc.min_plate_height : 24;
    const detH = (base.detection && base.detection.height) || 0;
    const valid = fmt ? fmt.valid : !!(base.format && base.format.valid);
    const violations = (fmt && fmt.violations) || (base.format && base.format.violations) || [];
    const corrections = (fmt && fmt.corrections) || [];

    let status = base.status || "rejected";
    let statusName = base.status_name || "识别不出";
    let reason = base.reason || "";
    let code = base.reason_code || "";
    let statusBy = "engine";

    if (edited) {
      statusBy = "manual";
      if (!disp.length) {
        status = "rejected"; statusName = "识别不出"; code = "det_fail";
        reason = "没有读到任何字符，无法给出车牌号";
      } else if (detH && detH < minH) {
        status = "rejected"; statusName = "识别不出"; code = "small_plate";
        reason = `车牌像素高 ${detH}px，低于本场景门限 ${minH}px——即使人工改对了字也不作数`;
      } else if (!valid && !sc.accept_ambiguous) {
        status = "rejected"; statusName = "识别不出"; code = "format_fail";
        reason = "人工修正后版式仍不通过：" + (violations[0] ? violations[0].msg : "不符合车牌号码规则") + "，本场景不接受不合规输出";
      } else if (conf >= thr) {
        status = "accepted"; statusName = "已识别"; code = "ok";
        reason = `人工修正后置信度 ${fmt3(conf)} ≥ 阈值 ${fmt2(thr)}，版式` + (valid ? "校验通过" : "有告警但本场景允许输出");
      } else if (sc.accept_ambiguous && conf >= thr - 0.12) {
        status = "candidate"; statusName = "候选"; code = "low_conf";
        reason = `人工修正后置信度 ${fmt3(conf)} 介于 ${fmt2(thr - 0.12)} 与阈值 ${fmt2(thr)} 之间，本场景允许带疑输出，请人工确认`;
      } else {
        status = "rejected"; statusName = "识别不出"; code = "low_conf";
        reason = `人工修正后置信度 ${fmt3(conf)} < 阈值 ${fmt2(thr)}，按本场景的代价比主动拒识`;
      }
    }

    return {
      data, list, idx, base, cells, disp, text: fmtText || text, rawText: text, fmt, edited,
      fmtScore, conf, thr, sc, status, statusName, reason, code, statusBy,
      valid, violations, corrections, type: (fmt && fmt.plate_type) || (base.format && base.format.plate_type) || "unknown",
      typeName: (fmt && fmt.type_name) || (base.format && base.format.type_name) || "—",
      detH, minH,
    };
  }

  /* ------------------------------------------------------------ 分步回放 A */
  function describeStep(n, E) {
    const base = E.base || {};
    const det = base.detection || {};
    const rec = base.recog || {};
    const q = base.quality || {};
    const data = E.data || {};
    const s = APP().state;
    const sc = E.sc;
    const srcName = SRC_NAME[det.source] || det.source || "未检出";
    if (n === 1) {
      const total = (E.list || []).length;
      if (!det.quad || !det.quad.length) {
        return "第 1 步 · 找车牌：没有找到符合「车牌长宽比 + 字符排列」的候选区域。可以换更宽松的场景，或在左下角手动框出车牌再识别。";
      }
      return `第 1 步 · 找车牌：定位到 ${total || 1} 个候选，当前看第 ${E.idx + 1} 个（来源：${srcName}）。` +
        `框高约 ${det.height || 0}px、倾斜约 ${det.angle != null ? det.angle : 0}°、检测得分 ${fmt2(det.score || 0)}。` +
        `图上彩色框就是它圈出的范围` + (total > 1 ? "，其它候选可在右下角切换。" : "。");
    }
    if (n === 2) {
      return `第 2 步 · 扶正：按检测框的方向把车牌重采样成 ${data.width ? "" : ""}正视图（统一 96px 高）。` +
        `原图里歪 ${det.angle != null ? det.angle : 0}° 的车牌在这里被拉平——歪得厉害与否，直接决定后面切字准不准。`;
    }
    if (n === 3) {
      return `第 3 步 · 增强：按当前场景的锐化强度 ${fmt2(sc.sharpen != null ? sc.sharpen : 0.5)} 做对比度拉伸 + 锐化，` +
        `把发灰、发暗的牌面拉出层次；质量档位 ${q.grade || "—"}（清晰度 ${q.breakdown ? fmt2(q.breakdown.sharpness) : "—"}）。`;
    }
    const chars = (rec.chars || []).length;
    return `第 4 步 · 切字与认字：二值化后按列投影切成 ${chars || E.disp.length} 段，再逐字和字形库比对。` +
      `上方格子里的数字是每个字的置信度，低于 0.6 的很可能认错——可以直接点右侧车牌上的那一位改掉。`;
  }

  function setStep(n, opts) {
    const data = APP().state.lastResult;
    step = Math.min(4, Math.max(1, n));
    document.querySelectorAll("#stageFlow .stage-card").forEach((card) => {
      const k = Number(card.dataset.stage);
      card.classList.toggle("stage-active", k === step);
      card.classList.toggle("stage-dim", k !== step);
    });
    const pos = $("stepPos");
    if (pos) pos.textContent = step + " / 4";
    if (data) {
      const E = effective(data);
      const desc = $("stepDesc");
      if (desc) desc.textContent = describeStep(step, E);
    }
    if (opts && opts.zoom) openZoomForStep(step);
  }

  function stopPlay() {
    if (playTimer) { clearInterval(playTimer); playTimer = null; }
    const b = $("stepPlay");
    if (b) b.textContent = "自动播放";
  }
  function togglePlay() {
    if (playTimer) { stopPlay(); return; }
    const b = $("stepPlay");
    b.textContent = "暂停播放";
    playTimer = setInterval(() => setStep(step >= 4 ? 1 : step + 1), 1700);
    setStep(step);
  }

  /* 放大查看：点阶段卡片打开遮罩层 */
  function stageImage(stage) {
    const E = APP().state.lastResult ? effective(APP().state.lastResult) : null;
    const base = (E && E.base) || {};
    if (stage === 1) return { src: $("imgOverlay").src, cap: "第 1 步 · 原图与检测框：彩框是引擎圈出的候选车牌" };
    if (stage === 2) return { src: $("imgWarped").src, cap: "第 2 步 · 扶正后的车牌：按检测框方向重采样的正面图" };
    if (stage === 3) return { src: $("imgEnhanced").src, cap: "第 3 步 · 增强后：对比度拉伸 + 锐化" };
    return {
      src: base.binary || $("imgEnhanced").src,
      cap: "第 4 步 · 切字前的二值图：白色为墨迹，按列投影切段并逐字匹配",
    };
  }
  function openZoomForStep(stage) {
    const info = stageImage(stage);
    if (!info.src) return APP().toast("这一步还没有图片可看");
    $("zoomImg").src = info.src;
    $("zoomCap").textContent = info.cap;
    $("zoomModal").hidden = false;
  }
  function closeZoom() { $("zoomModal").hidden = true; }

  /* ------------------------------------------------------------ 字符纠错 B */
  function ensureManual(data, idx) {
    const s = APP().state;
    if (!s.manual || s.manual.idx !== idx) {
      const base = plateList(data)[idx] || {};
      s.manual = { idx: idx, cells: baseCells(base).map((c) => Object.assign({}, c)) };
    }
    return s.manual;
  }

  function allowedForPos(E, i) {
    const n = E.cells.length;
    const hasXue = E.cells.some((c) => c.char === "学");
    if (i === 0) return POS0;
    if (i === 1) return LETTERS;
    if (n === 7 && i === n - 1 && hasXue) return ALNUM + SUFFIX;
    return ALNUM;
  }

  function openChooser(i) {
    const s = APP().state;
    const data = s.lastResult;
    if (!data) return;
    if (s.refMode) return APP().toast("当前显示的是离线参考结果，切回实时引擎后再改字");
    const E = effective(data);
    if (!E.cells.length) return APP().toast("这张图没有读出字符，没有可改的位置");
    if (chooserPos === i) { closeChooser(); return; }
    chooserPos = i;
    const man = ensureManual(data, E.idx);
    const cell = man.cells[i];
    const box = $("charChooser");
    box.hidden = false;
    box.innerHTML = "";

    const head = mk("div", "cc-head");
    head.appendChild(mk("span", "", `第 ${i + 1} 位换成：`));
    const close = mk("button", "btn tiny", "收起");
    close.type = "button";
    close.addEventListener("click", closeChooser);
    head.appendChild(close);
    box.appendChild(head);

    // 候选来源 1：引擎给出的备选字形（按相似度排序）
    const seenAlt = new Set();
    const alts = (cell.alts || []).filter((a) => {
      if (!a || !a.ch || a.ch === cell.char || seenAlt.has(a.ch)) return false;
      seenAlt.add(a.ch);
      return true;
    });
    if (alts.length) {
      const row = mk("div", "cc-row");
      row.appendChild(mk("span", "cc-k", "引擎备选"));
      alts.slice(0, 6).forEach((a) => {
        const b = mk("button", "cc-ch alt", a.ch);
        b.type = "button";
        b.title = `字形相似度 ${a.sim != null ? a.sim.toFixed(3) : "—"}`;
        b.addEventListener("click", () => applyChar(data, E.idx, i, a.ch));
        row.appendChild(b);
      });
      box.appendChild(row);
    }

    // 候选来源 2：该位置合法字符全集（省份 / 字母 / 字母数字）
    const domain = allowedForPos(E, i);
    const domainRow = mk("div", "cc-row");
    domainRow.appendChild(mk("span", "cc-k", i === 0 ? "省份简称" : i === 1 ? "发牌机关字母" : "字母 / 数字"));
    const grid = mk("div", "cc-grid");
    domain.split("").forEach((ch) => {
      const b = mk("button", "cc-ch" + (ch === cell.char ? " cur" : ""), ch);
      b.type = "button";
      b.addEventListener("click", () => applyChar(data, E.idx, i, ch));
      grid.appendChild(b);
    });
    domainRow.appendChild(grid);
    box.appendChild(domainRow);
    box.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }

  function closeChooser() {
    chooserPos = -1;
    const box = $("charChooser");
    if (box) { box.hidden = true; box.innerHTML = ""; }
  }

  function applyChar(data, idx, i, ch) {
    const s = APP().state;
    const man = ensureManual(data, idx);
    const cell = man.cells[i];
    if (!cell) return;
    cell.char = ch;
    cell.edited = ch !== cell.orig;
    // 如果全部改回原样，清掉人工修正状态
    if (!man.cells.some((c) => c.edited)) s.manual = null;
    closeChooser();
    if (data) APP().renderResult(data);
    const E = effective(data);
    APP().toast(`第 ${i + 1} 位已改为「${ch}」，结论已按当前场景阈值重算`);
    if (E.edited) s.compare = s.compare; // 对照结果仍保留，切换候选/场景时再清理
  }

  /* ------------------------------------------------------------ 渲染：结论区 */
  function renderAll(data) {
    if (!data) return;
    const s = APP().state;
    const E = effective(data);
    const base = E.base || {};
    const ref = !!s.refMode;

    // 图像：按当前选中候选刷新
    if (data.overlay) $("imgOverlay").src = data.overlay;
    const wsrc = base.warped || "";
    const esrc = base.enhanced || base.warped || "";
    $("imgWarped").src = wsrc;
    $("imgWarped").parentElement.style.display = wsrc ? "" : "none";
    $("imgEnhanced").src = esrc;
    $("imgEnhanced").parentElement.style.display = esrc ? "" : "none";

    // 状态徽章
    const badge = $("statusBadge");
    badge.className = "status-badge " + (E.status || "rejected");
    badge.textContent = E.statusName + (E.edited ? " · 人工修正" : "");

    // 结论一句
    const vl = $("verdictLine");
    vl.className = "verdict-line " + (E.status || "rejected");
    vl.textContent = verdictText(E, ref);

    // 可编辑车牌
    const box = $("plateDisplay");
    box.innerHTML = "";
    if (E.disp.length) {
      const p = mk("div", "plate-number editable");
      if (E.type === "new_energy") p.classList.add("green");
      else if (E.type === "special") p.classList.add("yellow");
      E.disp.forEach((c, i) => {
        const b = mk("button", "pchar" + (c.edited ? " edited" : ""), c.char);
        b.type = "button";
        b.dataset.pos = String(i);
        if (ref) {
          b.title = "离线参考结果（只读）";
          b.classList.add("readonly");
        } else {
          b.title = `第 ${i + 1} 位 · 字置信度 ${c.prob != null ? c.prob.toFixed(2) : "—"} · 点一下换字`;
        }
        b.addEventListener("click", () => openChooser(i));
        p.appendChild(b);
      });
      box.appendChild(p);
    } else {
      box.appendChild(mk("span", "plate-placeholder", "—— · ——"));
    }
    const hint = $("editHint");
    if (hint) {
      hint.hidden = !E.disp.length;
      hint.textContent = ref
        ? "当前是离线参考结果（只读）；切回「实时引擎」后可以手工改字"
        : "点上面任意一位字符可以换成引擎备选或该位置允许的字符，置信度与结论会立刻重算";
    }

    // 人工修正条
    const bar = $("manualBar");
    const changed = E.cells.filter((c) => c.edited);
    if (bar) {
      bar.hidden = !changed.length;
      if (!changed.length) $("manualWhat").textContent = "";
      if (changed.length) {
        $("manualWhat").textContent = changed.map((c) => {
          const i = E.cells.indexOf(c);
          return `第 ${i + 1} 位 ${c.orig}→${c.char}`;
        }).join("，");
      }
    }

    // 参考真值对比（仅内置样例）
    renderGt(E, ref);

    // 置信度
    $("confValue").textContent = fmt3(E.conf);
    const fill = $("confFill");
    fill.style.width = Math.max(2, E.conf * 100) + "%";
    fill.style.background = E.conf >= E.thr
      ? "linear-gradient(90deg,#4fd18b,#1f7d55)"
      : "linear-gradient(90deg,#ffb1a0,#c9453a)";
    $("confThreshold").hidden = false;
    $("confThreshold").style.left = Math.min(99, E.thr * 100) + "%";
    $("thresholdLabel").textContent = "阈值 " + fmt2(E.thr);
    const detScore = base.detection && base.detection.score != null ? base.detection.score : 0;
    $("detConf").textContent = "检测 " + fmt2(detScore);
    $("fmtScore").textContent = "版式 " + fmt2(E.fmtScore) + (E.violations.length ? "（" + E.violations.length + " 处不合规）" : "");

    // 理由
    const rb = $("reasonBox");
    rb.className = "reason-box " + (E.status || "rejected");
    rb.textContent = E.reason || "—";

    // 字符条（识别过程第 4 格）
    renderStrip(E);

    // 错误详情（版式违规等）
    renderViolations(E);

    // 候选（E）
    renderCandidatesList(E);

    // 诊断建议（F）与对照（C）
    renderAdvice(E);
    if ($("compareBox") && !s.compare) { $("compareBox").hidden = true; }
    if (s.compare) renderCompare();

    // 分步回放（A）
    const desc = $("stepDesc");
    if (desc) desc.textContent = describeStep(step, E);
    document.querySelectorAll("#stageFlow .stage-card").forEach((card) => {
      const k = Number(card.dataset.stage);
      card.classList.toggle("stage-active", k === step);
      card.classList.toggle("stage-dim", k !== step);
    });

    // 技术细节里的动态行
    renderDetails(E);

    // 四场景对照按钮
    const cb = $("compareBtn");
    if (cb) cb.disabled = !APP().state.lastFile || s.refMode;
  }

  function verdictText(E, ref) {
    const pre = (ref ? "参考引擎：" : "") + (E.edited ? "人工修正后：" : "");
    if (!E.disp.length) return pre + "没有读出车牌字符，无法给出结论";
    if (E.code === "small_plate") return pre + `车牌太小（高 ${E.detH}px < 门限 ${E.minH}px），按本场景规则拒识`;
    if (E.code === "format_fail") return pre + `版式校验不通过（${E.violations.length} 处不合规），本场景不接受不合规输出`;
    if (E.status === "accepted") return pre + `置信度 ${fmt3(E.conf)} ≥ 阈值 ${fmt2(E.thr)} → 输出「已识别」`;
    if (E.status === "candidate") return pre + `置信度 ${fmt3(E.conf)} 落在 ${fmt2(E.thr - 0.12)}–${fmt2(E.thr)} 的候选区 → 输出「候选」待人工确认`;
    return pre + `置信度 ${fmt3(E.conf)} < 阈值 ${fmt2(E.thr)} → 主动拒识`;
  }

  function renderGt(E, ref) {
    const s = APP().state;
    const box = $("gtChip");
    const gtMap = ENG().GT || {};
    const name = s.lastFile ? s.lastFile.name : "";
    const truth = gtMap[name];
    if (!truth) { box.hidden = true; return; }
    const got = (E.base && E.base.text) || "";
    const cur = E.disp.map((c) => c.char).join("");
    const accNow = ENG().charAccuracy ? ENG().charAccuracy(cur, truth) : null;
    const accRaw = ENG().charAccuracy ? ENG().charAccuracy(got, truth) : null;
    box.hidden = false;
    const level = accNow == null ? "na" : accNow >= 0.999 ? "ok" : accNow >= 0.7 ? "warn" : "bad";
    box.className = "gt-chip " + level;
    box.innerHTML =
      `<span class="gt-k">参考真值</span><span class="mono gt-t">${esc(truth)}</span>` +
      `<span class="gt-k">${ref ? "离线读出" : "引擎初读"}</span><span class="mono gt-g">${esc(got || "—")}</span>` +
      (E.edited ? `<span class="gt-k">修正后</span><span class="mono gt-t">${esc(cur || "—")}</span>` : "") +
      `<span class="gt-k">字准率</span><span class="mono gt-a">${accNow == null ? "—" : APP().pct(accNow, 1)}</span>` +
      (E.edited && accRaw != null ? `<span class="gt-k">初读</span><span class="mono">${APP().pct(accRaw, 1)}</span>` : "");
  }

  function renderStrip(E) {
    const box = $("charsStrip");
    if (!box) return;
    box.innerHTML = "";
    if (!E.disp.length) {
      box.appendChild(mk("span", "plate-placeholder", "无字符"));
      return;
    }
    E.disp.forEach((c, i) => {
      const cls = c.edited ? "good edited" : c.prob >= 0.9 ? "good" : c.prob >= 0.6 ? "mid" : "bad";
      const cell = mk("div", "char-cell " + cls);
      cell.appendChild(mk("span", "ch", c.char));
      cell.appendChild(mk("span", "pb", c.edited ? "改" : (c.prob != null ? c.prob.toFixed(2) : "—")));
      cell.title = `第 ${i + 1} 位 · 置信度 ${c.prob != null ? c.prob.toFixed(3) : "—"}${c.edited ? " · 人工修正" : ""}`;
      cell.addEventListener("click", () => openChooser(i));
      box.appendChild(cell);
    });
  }

  let violBox = null;
  function renderViolations(E) {
    if (!violBox) {
      violBox = mk("div", "viol-box");
      violBox.hidden = true;
      const rb = $("reasonBox");
      rb.parentElement.insertBefore(violBox, rb.nextSibling);
    }
    const items = [];
    E.violations.forEach((v) => items.push(`第 ${v.pos + 1} 位「${v.ch}」不符合车牌版式` + (v.msg ? "" : "")));
    if (!E.edited && E.corrections.length) {
      items.push("引擎已按版式自动纠正：" + E.corrections.map((c) => `第${c.pos + 1}位 ${c.from}→${c.to}`).join("，"));
    }
    violBox.hidden = !items.length;
    violBox.innerHTML = "";
    if (items.length) {
      const b = mk("b", "", E.violations.length ? "版式检查：" : "版式纠错：");
      violBox.appendChild(b);
      items.forEach((t) => violBox.appendChild(mk("div", "", "· " + t)));
    }
  }

  function renderDetails(E) {
    const panel = $("detailPanel");
    const kv = $("kvList");
    if (!panel || !kv) return;
    panel.hidden = false;
    kv.innerHTML = "";
    const base = E.base || {};
    const q = base.quality || (E.data && E.data.quality_pre) || {};
    const det = base.detection || {};
    const rec = base.recog || {};
    const rows = [
      ["车牌类型", E.typeName],
      ["质量档位", (q.grade || "-") + (q.grade_name ? " · " + q.grade_name : "") + (q.score != null ? "（" + fmt2(q.score) + " 分）" : "")],
      ["车牌像素高", q.plate_height || det.height ? (q.plate_height || det.height) + " px" : "—"],
      ["倾斜角", q.tilt_deg != null ? fmt2(q.tilt_deg) + "°" : "—"],
      ["检测来源", SRC_NAME[det.source] || det.source || "—"],
      ["识别假设", rec.variant ? rec.variant + " · " + (rec.layout || "?") + " 位布局" + (rec.flip ? " · 翻转 " + rec.flip + "°" : "") : "—"],
      ["尝试次数", rec.tried != null ? rec.tried + " 路二值化" : "—"],
      ["场景模板", (E.data && E.data.scenario_name) || scenarioMeta(APP().state.scenario).name],
    ];
    if (rec.chars && rec.chars.length) {
      rows.push(["逐字置信度", rec.chars.map((c) => `${c.char} ${c.prob != null ? c.prob.toFixed(2) : "—"}`).join("  ")]);
    }
    rows.forEach(([k, v]) => {
      const r = mk("div", "kv-row");
      r.appendChild(mk("span", "", k));
      r.appendChild(mk("span", "", v));
      kv.appendChild(r);
    });
  }

  /* ------------------------------------------------------------ 候选切换 E */
  function renderCandidatesList(E) {
    const panel = $("candidatesPanel");
    const list = $("candList");
    if (!panel || !list) return;
    const items = E.list || [];
    // 只有一个候选时没有「选」的必要；完全没检出时 plateList 会退回 [best]，同样隐藏
    if (items.length < 2) { panel.hidden = true; return; }
    panel.hidden = false;
    $("candCount").textContent = `共 ${items.length} 个 · 正在看第 ${E.idx + 1} 个`;
    list.innerHTML = "";
    items.forEach((p, i) => {
      const item = mk("button", "cand-item" + (i === E.idx ? " active" : ""));
      item.type = "button";
      const img = document.createElement("img");
      img.src = p.enhanced || p.warped || "";
      img.alt = "";
      item.appendChild(img);
      const txt = mk("div", "cand-txt");
      txt.appendChild(mk("b", "", (p.text || "(空)") + (i === 0 ? " · 首选" : "")));
      const sub = `候选 ${i + 1} · ${p.status_name || "—"} · ${(p.format && p.format.type_name) || "—"}`;
      txt.appendChild(mk("small", "", sub));
      item.appendChild(txt);
      item.appendChild(mk("div", "cand-conf", p.conf != null ? p.conf.toFixed(3) : "—"));
      item.addEventListener("click", () => {
        const s = APP().state;
        if (s.selectedPlate === i) return;
        s.selectedPlate = i;
        s.manual = null;
        closeChooser();
        if (s.lastResult) APP().renderResult(s.lastResult);
        setStep(1);
      });
      list.appendChild(item);
    });
  }

  /* ------------------------------------------------------------ 拒识建议 F */
  function adviceFor(E) {
    const tips = [];
    const s = APP().state;
    const base = E.base || {};
    const q = base.quality || (E.data && E.data.quality_pre) || {};
    const det = base.detection || {};
    const sc = E.sc;
    const has = E.disp.length > 0;
    if (!has) {
      tips.push({ k: "没找到车牌", v: "把左下角「手动预处理」里的图框到只剩车牌再识别，或换到「手持抓拍」场景（底色与尺寸限制最松）。" });
      if (q.issues && q.issues.length) tips.push({ k: "画面质量", v: q.issues.join("；") });
      return tips;
    }
    if (E.code === "small_plate") {
      tips.push({ k: "车牌太小", v: `车牌高 ${E.detH}px，低于本场景门限 ${E.minH}px。换「手持抓拍」（门限 16px）或「批量归档」（20px）可以放行；或在预处理里框出车牌区域放大后重试。` });
    }
    if (E.code === "format_fail" || E.violations.length) {
      tips.push({ k: "版式不合规", v: "有字符不在车牌规则允许的位置上：点右侧车牌上标红/存疑的字符换字，版式通过后会自动重算结论。" });
    }
    if (E.status !== "accepted" && E.status !== "candidate") {
      if (E.code === "low_conf" || E.conf < E.thr) {
        const gap = E.thr - E.conf;
        tips.push({ k: "差一点", v: `置信度 ${fmt3(E.conf)} 距当前场景阈值 ${fmt2(E.thr)} 还差 ${fmt3(Math.max(0, gap))}。可选：① 点车牌上置信度偏低的字符人工核对；② 换「手持抓拍 / 批量归档」这类更宽松的场景；③ 先试四场景对照看别的场景怎么判。` });
      }
    }
    if (q.breakdown) {
      if (q.breakdown.sharpness < 0.42) tips.push({ k: "图有点糊", v: "清晰度偏低。换个更近、更稳的距离重拍效果最好；也可以先调高对比度再试。" });
      if (q.breakdown.brightness < 0.4) tips.push({ k: "曝光偏差", v: "画面偏" + ((q.raw && q.raw.mean_luma < 132) ? "暗" : "亮") + "。可在预处理里把亮度往相反方向拉一点。" });
      if (q.breakdown.tilt < 0.55) tips.push({ k: "歪得厉害", v: "车牌倾斜较多，已尽量扶正；倾斜越大切字越容易出错，能正着拍最好。" });
    }
    // 低置信字符
    const weak = E.disp.map((c, i) => ({ c, i })).filter((x) => !x.c.edited && x.c.prob < 0.6);
    if (weak.length) {
      tips.push({ k: "可疑字符", v: "第 " + weak.map((x) => x.i + 1).join("、") + " 位置信度低于 0.6，最可能读错——建议优先核对或点它改字。" });
    }
    if (E.status === "candidate") {
      tips.push({ k: "待确认", v: "当前场景允许「带疑输出」，所以结论是「候选」：请像核对快递单号一样看一遍车牌，确认或改字。" });
    }
    return tips;
  }

  function renderAdvice(E) {
    const card = $("adviceCard");
    const retry = $("adviceRetry");
    if (!card) return;
    const rejectedish = E.status !== "accepted";
    if (!rejectedish) {
      card.hidden = true;
      if (retry) retry.hidden = true;
      return;
    }
    const tips = adviceFor(E);
    card.hidden = false;
    card.innerHTML = "";
    const head = mk("div", "advice-head");
    head.appendChild(mk("b", "", E.status === "candidate" ? "待确认：这样核对更快" : "识别不出？下一步可以这样做"));
    const cmp = mk("button", "btn tiny", "四场景对照");
    cmp.type = "button";
    cmp.addEventListener("click", runCompare);
    head.appendChild(cmp);
    card.appendChild(head);
    tips.forEach((t) => {
      const row = mk("div", "advice-row");
      row.appendChild(mk("span", "advice-k", t.k));
      row.appendChild(mk("span", "advice-v", t.v));
      card.appendChild(row);
    });
    if (retry) {
      const sc = APP().state.scenario;
      const loose = sc !== "handheld" && sc !== "archive";
      retry.hidden = !loose;
      retry.onclick = () => {
        const target = sc === "checkpoint" ? "parking" : "handheld";
        APP().setScenario(target, true);
        APP().toast("已切到「" + scenarioMeta(target).name + "」并重新识别");
      };
    }
  }

  /* ------------------------------------------------------------ 四场景对照 C */
  async function runCompare() {
    const s = APP().state;
    if (s.refMode) return APP().toast("请先切回实时引擎再做对照");
    if (!s.lastFile) return APP().toast("先上传一张车图或点一张样例");
    if (compareBusy) return;
    compareBusy = true;
    const btn = $("compareBtn");
    const box = $("compareBox");
    if (btn) { btn.disabled = true; btn.textContent = "对照计算中…"; }
    box.hidden = false;
    box.innerHTML = '<div class="cmp-loading">同一张图，正在按四个场景各跑一遍（约 2–4 秒）…</div>';
    const seq = s.runSeq;
    const keys = (s.scenarios.length ? s.scenarios : [{ key: "parking" }, { key: "checkpoint" }, { key: "handheld" }, { key: "archive" }]).map((x) => x.key);
    const order = ["checkpoint", "parking", "handheld", "archive"].filter((k) => keys.includes(k))
      .concat(keys.filter((k) => !["checkpoint", "parking", "handheld", "archive"].includes(k)));
    try {
      const payload = await buildFile(s.lastFile);
      const rows = [];
      for (const key of order) {
        const fd = new FormData();
        fd.append("image", payload, s.lastFile.name || "upload.jpg");
        fd.append("scenario", key);
        const res = await fetch((window.HYJJ_API_BASE || "/api") + "/recognize", { method: "POST", body: fd });
        const d = await res.json();
        if (seq !== s.runSeq) return;
        rows.push({ key, data: d && d.ok ? d : null });
      }
      s.compare = { rows };
      renderCompare();
    } catch (err) {
      box.innerHTML = '<div class="cmp-loading">对照失败：' + esc(err && err.message || err) + "</div>";
    } finally {
      compareBusy = false;
      if (btn) { btn.disabled = !s.lastFile; btn.textContent = "四场景对照"; }
    }
  }
  let compareBusy = false;

  function renderCompare() {
    const s = APP().state;
    const box = $("compareBox");
    if (!box || !s.compare) return;
    box.hidden = false;
    box.innerHTML = "";
    const head = mk("div", "cmp-head");
    head.appendChild(mk("b", "", "四场景对照 · 同一张图、同一套引擎，只换工作点"));
    const close = mk("button", "btn tiny", "收起");
    close.type = "button";
    close.addEventListener("click", () => { box.hidden = true; });
    head.appendChild(close);
    box.appendChild(head);

    const table = document.createElement("table");
    table.className = "cmp-table";
    table.innerHTML = "<thead><tr><th>场景 / 阈值</th><th>结论</th><th>置信度</th><th>读出</th></tr></thead>";
    const tb = document.createElement("tbody");
    s.compare.rows.forEach((row) => {
      const meta = scenarioMeta(row.key);
      const d = row.data;
      const tr = document.createElement("tr");
      tr.className = "cmp-row" + (row.key === s.scenario ? " active" : "");
      tr.title = "点这一行切到该场景查看完整结果";
      if (!d) {
        tr.innerHTML = `<td>${esc(meta.name)}</td><td colspan="3">计算失败</td>`;
      } else {
        const b = d.best || {};
        const st = b.status || "rejected";
        const thrV = b.threshold != null ? b.threshold : engScenario(row.key).conf_threshold;
        tr.innerHTML =
          `<td><b>${esc(meta.name)}</b><small class="cmp-sub">阈值 ${fmt2(thrV)}</small></td>` +
          `<td><span class="status-badge ${st}">${esc(b.status_name || "识别不出")}</span></td>` +
          `<td class="mono">${b.conf != null ? fmt3(b.conf) : "—"}</td>` +
          `<td class="mono cmp-plate">${esc(b.text || "—")}</td>`;
      }
      tr.addEventListener("click", () => {
        if (!d) return;
        APP().setScenario(row.key, false);
        const st2 = APP().state;
        st2.lastResult = d;
        st2.liveResult = d;
        st2.refMode = false;
        st2.selectedPlate = 0;
        st2.manual = null;
        closeChooser();
        APP().renderResult(d);
        APP().renderRefBtnSafe && APP().renderRefBtnSafe();
        APP().updateRefBtn && APP().updateRefBtn();
      });
      tb.appendChild(tr);
    });
    table.appendChild(tb);
    const wrap = mk("div", "cmp-wrap");
    wrap.appendChild(table);
    box.appendChild(wrap);
    box.appendChild(mk("p", "cmp-note", "点任意一行，可把这张图切到该场景查看完整过程。参考引擎的结论若与实时引擎不同，以实时引擎为准。"));
  }

  /* ------------------------------------------------------------ 手动预处理 D */
  function preIsDefault(p) {
    return !p || (!p.rot && p.bright === 1 && p.contrast === 1 && !p.crop);
  }

  function loadPreImage() {
    const s = APP().state;
    const f = s.baseFile;
    if (!f) { preImg = null; preImgName = ""; return Promise.resolve(null); }
    const key = (f.name || "") + "|" + (f.size || 0) + "|" + (f.lastModified || 0);
    if (preImg && preImgName === key) return Promise.resolve(preImg);
    return new Promise((resolve) => {
      const img = new Image();
      const url = URL.createObjectURL(f);
      img.onload = () => { URL.revokeObjectURL(url); preImg = img; preImgName = key; resolve(img); };
      img.onerror = () => { URL.revokeObjectURL(url); preImg = null; resolve(null); };
      img.src = url;
    });
  }

  async function redrawPre() {
    const cv = $("preCanvas");
    const empty = $("preEmpty");
    if (!cv) return;
    const s = APP().state;
    const img = await loadPreImage();
    if (!img) {
      empty.hidden = false;
      const ctx = cv.getContext("2d");
      ctx.clearRect(0, 0, cv.width, cv.height);
      preLayout = null;
      return;
    }
    empty.hidden = true;
    const W = cv.width, H = cv.height;
    const ctx = cv.getContext("2d");
    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = "#071018";
    ctx.fillRect(0, 0, W, H);
    const p = s.pre;
    const rot = p.rot || 0;
    const iw = img.naturalWidth, ih = img.naturalHeight;
    const swap = (rot % 180) !== 0;
    const rw = swap ? ih : iw, rh = swap ? iw : ih;
    const fit = Math.min((W - 16) / rw, (H - 16) / rh);
    const dw = rw * fit, dh = rh * fit;
    const ox = (W - dw) / 2, oy = (H - dh) / 2;
    ctx.save();
    ctx.filter = `brightness(${p.bright}) contrast(${p.contrast})`;
    ctx.translate(ox + dw / 2, oy + dh / 2);
    ctx.rotate(rot * Math.PI / 180);
    ctx.drawImage(img, -dw * (iw / rw) / 2, -dh * (ih / rh) / 2, dw * (iw / rw), dh * (ih / rh));
    ctx.restore();
    preLayout = { ox, oy, dw, dh };
    if (p.crop) {
      const x = ox + p.crop.x * dw, y = oy + p.crop.y * dh, w = p.crop.w * dw, h = p.crop.h * dh;
      ctx.save();
      ctx.strokeStyle = "rgba(169,220,234,.12)";
      ctx.lineWidth = 1;
      ctx.beginPath(); ctx.rect(ox, oy, dw, dh); ctx.stroke();
      ctx.fillStyle = "rgba(6,13,20,.55)";
      ctx.fillRect(ox, oy, dw, Math.max(0, y - oy));
      ctx.fillRect(ox, y + h, dw, Math.max(0, oy + dh - (y + h)));
      ctx.fillRect(ox, y, Math.max(0, x - ox), h);
      ctx.fillRect(x + w, y, Math.max(0, ox + dw - (x + w)), h);
      ctx.strokeStyle = "#a9dcea";
      ctx.lineWidth = 2;
      ctx.strokeRect(x, y, w, h);
      ctx.restore();
    }
    const hint = $("preHint");
    if (hint) {
      const parts = [];
      if (rot) parts.push("旋转 " + rot + "°");
      if (p.crop) parts.push(`框选 ${(p.crop.w * 100).toFixed(0)}% × ${(p.crop.h * 100).toFixed(0)}% 画面`);
      if (p.bright !== 1) parts.push("亮度 " + p.bright.toFixed(2));
      if (p.contrast !== 1) parts.push("对比度 " + p.contrast.toFixed(2));
      hint.textContent = parts.length
        ? "待应用：" + parts.join(" · ") + "　—— 点下面按钮重新识别"
        : "提示：框得只比车牌大一圈效果最好，别把整辆车都框进去。";
    }
  }

  function canvasPos(ev) {
    const cv = $("preCanvas");
    const r = cv.getBoundingClientRect();
    return {
      x: (ev.clientX - r.left) * (cv.width / r.width),
      y: (ev.clientY - r.top) * (cv.height / r.height),
    };
  }
  function normInLayout(pt) {
    const L = preLayout;
    if (!L) return null;
    return {
      x: (pt.x - L.ox) / L.dw,
      y: (pt.y - L.oy) / L.dh,
    };
  }

  function bindPre() {
    const cv = $("preCanvas");
    if (!cv) return;
    cv.addEventListener("pointerdown", (ev) => {
      const s = APP().state;
      if (!preImg || !preLayout) return;
      const a = normInLayout(canvasPos(ev));
      if (!a) return;
      if (a.x < 0 || a.x > 1 || a.y < 0 || a.y > 1) return;
      drag = { ax: Math.min(1, Math.max(0, a.x)), ay: Math.min(1, Math.max(0, a.y)), moved: false };
      try { cv.setPointerCapture(ev.pointerId); } catch (_) {}
      ev.preventDefault();
    });
    cv.addEventListener("pointermove", (ev) => {
      if (!drag) return;
      const a = normInLayout(canvasPos(ev));
      if (!a) return;
      const x1 = Math.min(1, Math.max(0, a.x)), y1 = Math.min(1, Math.max(0, a.y));
      const x0 = Math.min(drag.ax, x1), y0 = Math.min(drag.ay, y1);
      const w = Math.abs(x1 - drag.ax), h = Math.abs(y1 - drag.ay);
      if (w > 0.02 && h > 0.02) {
        drag.moved = true;
        APP().state.pre.crop = { x: x0, y: y0, w, h };
        schedulePreRedraw();
      }
    });
    const end = () => {
      if (!drag) return;
      const moved = drag.moved;
      drag = null;
      const c = APP().state.pre.crop;
      if (moved && c && (c.w < 0.04 || c.h < 0.03)) APP().state.pre.crop = null;
      schedulePreRedraw();
    };
    cv.addEventListener("pointerup", end);
    cv.addEventListener("pointercancel", end);
    cv.addEventListener("pointerleave", () => { if (drag) end(); });

    $("preRot").addEventListener("click", () => {
      const s = APP().state;
      if (!s.baseFile) return APP().toast("先上传一张车图或点一张样例");
      s.pre.rot = ((s.pre.rot || 0) + 90) % 360;
      s.pre.crop = null;
      redrawPre();
    });
    $("preClearCrop").addEventListener("click", () => {
      APP().state.pre.crop = null;
      redrawPre();
    });
    $("preReset").addEventListener("click", () => {
      const s = APP().state;
      s.pre = { rot: 0, bright: 1, contrast: 1, crop: null };
      syncPreInputs();
      redrawPre();
    });
    const br = $("preBright"), co = $("preContrast");
    br.addEventListener("input", () => {
      APP().state.pre.bright = Number(br.value) / 100;
      $("preBrightOut").textContent = APP().state.pre.bright.toFixed(2);
      schedulePreRedraw();
    });
    co.addEventListener("input", () => {
      APP().state.pre.contrast = Number(co.value) / 100;
      $("preContrastOut").textContent = APP().state.pre.contrast.toFixed(2);
      schedulePreRedraw();
    });
    $("preApply").addEventListener("click", async () => {
      const s = APP().state;
      if (!s.baseFile) return APP().toast("先上传一张车图或点一张样例");
      if (preIsDefault(s.pre)) {
        if (s.lastFile) APP().runSingle(s.lastFile);
        return APP().toast("还没有做任何预处理，按原图重新识别一次");
      }
      if (!s.lastFile) s.lastFile = s.baseFile;
      APP().runSingle(s.lastFile);
    });
  }

  function syncPreInputs() {
    const p = APP().state.pre;
    if ($("preBright")) { $("preBright").value = Math.round(p.bright * 100); $("preBrightOut").textContent = p.bright.toFixed(2); }
    if ($("preContrast")) { $("preContrast").value = Math.round(p.contrast * 100); $("preContrastOut").textContent = p.contrast.toFixed(2); }
  }
  function schedulePreRedraw() {
    if (rafPending) return;
    rafPending = true;
    requestAnimationFrame(() => { rafPending = false; redrawPre(); });
  }

  /* 把预处理真正落到像素上：返回要发给识别引擎的 File（未做任何处理则原样返回） */
  async function buildFile(file) {
    const s = APP().state;
    const p = s.pre;
    if (preIsDefault(p)) return file;
    const img = await loadPreImage();
    if (!img) return file;
    const iw = img.naturalWidth, ih = img.naturalHeight;
    const baseScale = Math.min(1, 2200 / Math.max(iw, ih));
    const dw = Math.max(1, Math.round(iw * baseScale)), dh = Math.max(1, Math.round(ih * baseScale));
    const rot = ((p.rot || 0) % 360 + 360) % 360;
    const swap = (rot % 180) !== 0;
    const rw = swap ? dh : dw, rh = swap ? dw : dh;
    const tmp = document.createElement("canvas");
    tmp.width = rw; tmp.height = rh;
    const tc = tmp.getContext("2d");
    tc.fillStyle = "#000";
    tc.fillRect(0, 0, rw, rh);
    tc.save();
    tc.translate(rw / 2, rh / 2);
    tc.rotate(rot * Math.PI / 180);
    tc.drawImage(img, -dw / 2, -dh / 2, dw, dh);
    tc.restore();

    const c = p.crop || { x: 0, y: 0, w: 1, h: 1 };
    const sx = Math.max(0, Math.min(rw - 8, Math.floor(c.x * rw)));
    const sy = Math.max(0, Math.min(rh - 8, Math.floor(c.y * rh)));
    const sw = Math.max(8, Math.min(rw - sx, Math.round(c.w * rw)));
    const sh = Math.max(8, Math.min(rh - sy, Math.round(c.h * rh)));
    const outScale = Math.min(1, 1600 / Math.max(sw, sh));
    const ow = Math.max(8, Math.round(sw * outScale)), oh = Math.max(8, Math.round(sh * outScale));
    const out = document.createElement("canvas");
    out.width = ow; out.height = oh;
    const oc = out.getContext("2d");
    oc.fillStyle = "#000";
    oc.fillRect(0, 0, ow, oh);
    oc.save();
    oc.filter = `brightness(${p.bright}) contrast(${p.contrast})`;
    oc.drawImage(tmp, sx, sy, sw, sh, 0, 0, ow, oh);
    oc.restore();
    const blob = await new Promise((res) => out.toBlob((b) => res(b), "image/jpeg", 0.92));
    if (!blob) return file;
    const nm = (file && file.name ? file.name : "upload") + (/\.jpg$/i.test((file && file.name) || "") ? "" : ".jpg");
    try {
      return new File([blob], nm, { type: "image/jpeg", lastModified: Date.now() });
    } catch (_) {
      blob.name = nm;
      return blob;
    }
  }

  /* ------------------------------------------------------------ 生命周期钩子 */
  function onInit() {
    bindPre();
    // 窄屏下左列会被挤到正文前面：预处理面板默认收起，不占首屏
    const prePanel = $("prePanel");
    if (prePanel && window.matchMedia && window.matchMedia("(max-width: 1280px)").matches) prePanel.open = false;
    document.querySelectorAll("#stageFlow .stage-card").forEach((card) => {
      card.addEventListener("click", () => {
        const k = Number(card.dataset.stage);
        setStep(k);
        openZoomForStep(k);
      });
    });
    const prev = $("stepPrev"), next = $("stepNext"), play = $("stepPlay");
    prev.addEventListener("click", () => { stopPlay(); setStep(step <= 1 ? 4 : step - 1); });
    next.addEventListener("click", () => { stopPlay(); setStep(step >= 4 ? 1 : step + 1); });
    play.addEventListener("click", togglePlay);
    $("compareBtn").addEventListener("click", runCompare);
    $("manualUndo").addEventListener("click", () => {
      const data = APP().state.lastResult;
      APP().state.manual = null;
      closeChooser();
      if (data) APP().renderResult(data);
      APP().toast("已还原为引擎原始识别结果");
    });
    $("zoomClose").addEventListener("click", closeZoom);
    $("zoomModal").addEventListener("click", (e) => { if (e.target === $("zoomModal")) closeZoom(); });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") { closeZoom(); closeChooser(); }
      const inField = !!(e.target && e.target.closest && e.target.closest("input,textarea,select"));
      if (e.key === "ArrowRight" && !inField) { stopPlay(); setStep(step >= 4 ? 1 : step + 1); }
      if (e.key === "ArrowLeft" && !inField) { stopPlay(); setStep(step <= 1 ? 4 : step - 1); }
    });
    document.addEventListener("click", (e) => {
      if (chooserPos < 0) return;
      const box = $("charChooser");
      if (box && box.contains(e.target)) return;
      if ($("plateDisplay") && $("plateDisplay").contains(e.target)) return;
      if (e.target.closest && e.target.closest("#charsStrip")) return;
      closeChooser();
    });
    // 场景切换（点左侧场景卡）时清理对照与高亮
    const scBox = $("scenarios");
    if (scBox) scBox.addEventListener("click", (e) => {
      if (e.target.closest(".sc-item")) {
        const s = APP().state;
        s.compare = null;
        s.manual = null;
        closeChooser();
        stopPlay();
        step = 1;
        if ($("compareBox")) $("compareBox").hidden = true;
      }
    }, true);
  }

  function onNewFile() {
    const s = APP().state;
    s.compare = null;
    closeChooser();
    preImg = null;
    preImgName = "";
    syncPreInputs();
    const hint = $("preHint");
    if (hint) hint.textContent = "提示：框得只比车牌大一圈效果最好，别把整辆车都框进去。";
    if ($("compareBox")) $("compareBox").hidden = true;
    redrawPre();
  }

  function onRunStart() {
    stopPlay();
    step = 1;
    closeChooser();
    const s = APP().state;
    s.manual = null;
    s.compare = null;
    s.selectedPlate = 0;
    const vl = $("verdictLine");
    if (vl) { vl.className = "verdict-line"; vl.textContent = "正在识别这张图，请稍候…"; }
    if ($("confThreshold")) $("confThreshold").hidden = true;
    if ($("adviceCard")) $("adviceCard").hidden = true;
    if ($("adviceRetry")) $("adviceRetry").hidden = true;
    if ($("compareBox")) $("compareBox").hidden = true;
    if ($("manualBar")) $("manualBar").hidden = true;
    if ($("charChooser")) { $("charChooser").hidden = true; $("charChooser").innerHTML = ""; }
    if ($("candidatesPanel")) $("candidatesPanel").hidden = true;
    if ($("gtChip")) $("gtChip").hidden = true;
    if ($("editHint")) $("editHint").hidden = true;
    if (violBox) violBox.hidden = true;
    const pd = $("plateDisplay");
    if (pd) pd.innerHTML = '<span class="plate-placeholder">—— · ——</span>';
    chooserPos = -1;
    const cb = $("compareBtn");
    if (cb) { cb.disabled = true; cb.textContent = "四场景对照"; }
    syncPreInputs();
    redrawPre();
  }

  function afterResult(data) {
    const E = effective(data);
    setStep(1);
    // 预处理生效时在提示里写明
    const p = APP().state.pre;
    if (!preIsDefault(p)) {
      const parts = [];
      if (p.rot) parts.push("旋转 " + p.rot + "°");
      if (p.crop) parts.push("框选裁剪");
      if (p.bright !== 1) parts.push("亮度 " + p.bright.toFixed(2));
      if (p.contrast !== 1) parts.push("对比度 " + p.contrast.toFixed(2));
      const hint = $("preHint");
      if (hint) hint.textContent = "已应用：" + parts.join(" · ") + "（改滑块或框选后可再次点按钮重新识别）";
    }
    // 低置信时把建议卡滚进视野（桌面端右侧可见即可）
    if (E.status !== "accepted" && E.disp.length) {
      const card = $("adviceCard");
      if (card && !card.hidden) {
        try { card.scrollIntoView({ block: "nearest", behavior: "smooth" }); } catch (_) {}
      }
    }
  }

  window.HYJJ_UPGRADE = { onInit, onNewFile, onRunStart, afterResult, renderAll, buildFile, resetPre: onNewFile };
})();
