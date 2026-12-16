/* 浏览器端实时引擎适配层
 * ------------------------------------------------------------
 * 把 HYJJ_ENGINE.recognize() 的输出，包装成页面原本约定的 /api/* 响应结构。
 * 这样 app.js 一行渲染逻辑都不用改，而「上传自己的照片」是真的在本地跑完
 * 检测 → 矫正 → 二值化 → 切分 → 识别 → 决策 全流程，不依赖任何后端。
 *
 * 离线固化的 data/results/*.json 仍然保留：引擎不可用时自动兜底回放。
 */
(() => {
  const ROOT = new URL("./", location.href);
  const file = (p) => new URL(p, ROOT).href;
  const origFetch = window.fetch.bind(window);
  const cache = new Map();

  async function json(path) {
    if (!cache.has(path)) {
      cache.set(path, origFetch(file(path)).then((r) => {
        if (!r.ok) throw new Error("缺少数据文件 " + path);
        return r;
      }));
    }
    return (await cache.get(path)).clone();
  }

  const reply = (obj) =>
    new Response(JSON.stringify(obj), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });

  async function sampleList() {
    const blob = await (await json("data/samples.json")).json();
    return blob.samples || [];
  }

  async function resultOf(name, scenario) {
    const stem = name.replace(/\.[^.]+$/, "");
    return (await json(`data/results/${stem}__${scenario || "parking"}.json`)).json();
  }

  // ---------------------------------------------------------------- 实时引擎
  const loadImage = (src) =>
    new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error("这张图片解不开，换一张试试"));
      img.src = typeof src === "string" ? src : URL.createObjectURL(src);
    });

  const hasEngine = () => !!(window.HYJJ_ENGINE && window.HYJJ_ENGINE.recognize);

  /* 只把页面要用的字段拷出来：引擎结果里挂着 canvas 对象，
     直接 JSON.stringify 会带出一堆没用的东西。 */
  function clean(p) {
    if (!p) return null;
    return {
      text: p.text || "",
      raw_text: p.raw_text || "",
      conf: p.conf || 0,
      status: p.status || "rejected",
      status_name: p.status_name || "识别不出",
      reason: p.reason || "",
      reason_code: p.reason_code || "det_fail",
      threshold: p.threshold || 0,
      detection: p.detection || null,
      quality: p.quality || null,
      format: p.format || null,
      recog: p.recog || null,
      plate_score: p.plate_score != null ? p.plate_score : null,
      warped: p.warped || "",
      enhanced: p.enhanced || "",
      binary: p.binary || "",
    };
  }

  async function liveOne(input, scenario) {
    const eng = window.HYJJ_ENGINE;
    const img = await loadImage(input);
    // 让「识别中」先画出来，再跑同步的重活
    await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
    const t0 = performance.now();
    const r = eng.recognize(img, scenario);
    const wall = performance.now() - t0;
    if (typeof input !== "string") URL.revokeObjectURL(img.src);
    const best = clean(r.best);
    return {
      ok: true,
      engine: r.engine || "browser",
      message: (best && best.reason) || "",
      width: r.width,
      height: r.height,
      original: r.original,
      overlay: r.overlay,
      plates: (r.plates || []).map(clean),
      best,
      quality_pre: r.quality_pre || (best && best.quality) || null,
      scenario: r.scenario,
      scenario_name: r.scenario_name,
      params: r.params,
      timings: Object.assign({}, r.timings, { wall: Math.round(wall) }),
      detections: r.detections,
      diagnosis: r.diagnosis,
      backend_note: ["浏览器端引擎 · 纯 JavaScript，无后端、无权重下载"],
      static: false,
    };
  }

  // ---------------------------------------------------------------- 路由
  window.fetch = async (input, init) => {
    const url = typeof input === "string" ? input : (input && input.url) || "";
    const path = new URL(url, location.href).pathname;

    // 图片、脚本这类普通请求照常走网络
    if (!/\/api\//.test(path)) return origFetch(input, init);

    const api = path.split("/api/")[1] || "";

    if (api === "scenarios") return json("data/scenarios.json");
    if (api === "health") {
      return reply({
        ok: true,
        backend: [hasEngine() ? "浏览器端引擎 v" + (window.HYJJ_ENGINE.version || "2") : "离线回放"],
      });
    }
    if (api === "metrics") return json("data/metrics.json");

    if (api === "samples") {
      const samples = await sampleList();
      return reply({ ok: true, samples });
    }

    if (api === "recognize") {
      const form = init && init.body;
      const fileObj = form && form.get ? form.get("image") : null;
      const scenario = (form && form.get ? form.get("scenario") : "") || "parking";
      if (!fileObj) return reply({ ok: false, message: "没有收到图片" });

      if (hasEngine()) {
        try {
          return reply(await liveOne(fileObj, scenario));
        } catch (err) {
          const samples = await sampleList();
          if (samples.includes(fileObj.name)) return reply(await resultOf(fileObj.name, scenario));
          return reply({ ok: false, message: "识别失败：" + (err.message || err) });
        }
      }
      const samples = await sampleList();
      if (samples.includes(fileObj.name)) return reply(await resultOf(fileObj.name, scenario));
      return reply({ ok: false, message: "识别引擎不可用" });
    }

    if (api === "batch") {
      const form = init && init.body;
      const scenario = (form && form.get ? form.get("scenario") : "") || "parking";
      const files = (form && form.getAll ? form.getAll("images") : []) || [];

      const rows = [];
      let elapsed = 0;

      if (hasEngine()) {
        // 有上传就逐张实时跑；没上传就用内置样例实时跑一遍
        const items = files.length
          ? files.map((f) => ({ name: f.name, src: f }))
          : (await sampleList()).map((n) => ({ name: n, src: file("samples/" + n) }));

        for (const it of items) {
          try {
            const d = await liveOne(it.src, scenario);
            const b = d.best || {};
            elapsed += (d.timings && d.timings.total) || 0;
            rows.push({
              filename: it.name,
              ok: true,
              text: b.text || "",
              status: b.status || "rejected",
              status_name: b.status_name || "识别不出",
              conf: b.conf || 0,
              grade: (b.quality && b.quality.grade) || "-",
              reason: b.reason || "",
              reason_code: b.reason_code || "det_fail",
              plate_type: (b.format && b.format.type_name) || "",
              elapsed_ms: Math.round(((d.timings && d.timings.total) || 0) * 10) / 10,
              thumb: d.overlay || d.original || "",
            });
          } catch (err) {
            rows.push({
              filename: it.name, ok: false, text: "", status: "rejected",
              status_name: "出错", conf: 0, grade: "-", reason: String(err.message || err),
              reason_code: "error", plate_type: "", elapsed_ms: 0, thumb: "",
            });
          }
        }
        return reply({ ok: true, scenario, count: rows.length, elapsed_ms: Math.round(elapsed), rows, live: true });
      }

      // 兜底：回放固化结果
      const samples = await sampleList();
      for (const name of samples) {
        const d = await resultOf(name, scenario);
        const b = d.best || {};
        const ms = (d.timings && d.timings.total) || 0;
        elapsed += ms;
        rows.push({
          filename: name, ok: true, text: b.text || "", status: b.status || "rejected",
          status_name: b.status_name || "识别不出", conf: b.conf || 0,
          grade: (b.quality && b.quality.grade) || "-", reason: b.reason || "",
          reason_code: b.reason_code || "det_fail",
          plate_type: (b.format && b.format.type_name) || "",
          elapsed_ms: Math.round(ms * 10) / 10, thumb: d.overlay || d.original || "",
        });
      }
      return reply({ ok: true, scenario, count: rows.length, elapsed_ms: Math.round(elapsed), rows });
    }

    return reply({ ok: false, message: "静态演示未实现该接口：" + api });
  };

  window.HYJJ_STATIC = true;
  window.HYJJ_LIVE = hasEngine();
  window.HYJJ_SAMPLE_BASE = "samples/";
  window.HYJJ_API_BASE = "api";
  window.HYJJ_BANNER_TEXT =
    "识别全部在你自己的浏览器里完成：颜色/边缘找候选 → 旋转框矫正 → 对比度增强与二值化 → 投影切分 → 字形模板匹配 → 版式校验与场景阈值决策。上传的车图不会发往任何服务器。";
})();
