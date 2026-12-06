/* 静态演示版：把 /api/* 换成本地 JSON，前端代码一行没改。
 * 数据由 scripts/export_static.py 用真实流水线跑出来。 */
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
    Promise.resolve(new Response(JSON.stringify(obj), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    }));

  async function sampleList() {
    const blob = await (await json("data/samples.json")).json();
    return blob.samples || [];
  }

  async function resultOf(name, scenario) {
    const stem = name.replace(/\.[^.]+$/, "");
    return (await json(`data/results/${stem}__${scenario || "parking"}.json`)).json();
  }

  window.fetch = async (input, init) => {
    const url = typeof input === "string" ? input : (input && input.url) || "";
    const path = new URL(url, location.href).pathname;

    // 图片、脚本这类普通请求照常走网络
    if (!/\/api\//.test(path)) return origFetch(input, init);

    const api = path.split("/api/")[1] || "";

    if (api === "scenarios") return json("data/scenarios.json");
    if (api === "health") return reply({ ok: true, backend: ["离线演示"] });
    if (api === "metrics") return json("data/metrics.json");

    if (api === "samples") {
      const samples = await sampleList();
      return reply({ ok: true, samples });
    }

    if (api === "recognize") {
      const form = init && init.body;
      const fileObj = form && form.get ? form.get("image") : null;
      const scenario = (form && form.get ? form.get("scenario") : "") || "parking";
      const name = fileObj && fileObj.name;
      const samples = await sampleList();
      if (!name || !samples.includes(name)) {
        return reply({
          ok: false,
          message: "离线演示只回放内置样例；实时识别请在本地运行 app.py",
        });
      }
      return reply(await resultOf(name, scenario));
    }

    if (api === "batch") {
      const form = init && init.body;
      const scenario = (form && form.get ? form.get("scenario") : "") || "parking";
      const samples = await sampleList();
      const rows = [];
      let elapsed = 0;
      for (const name of samples) {
        const d = await resultOf(name, scenario);
        const b = d.best || {};
        const ms = (d.timings && d.timings.total) || 0;
        elapsed += ms;
        rows.push({
          filename: name,
          ok: true,
          text: b.text || "",
          status: b.status || "rejected",
          status_name: b.status_name || "识别不出",
          conf: b.conf || 0,
          grade: (b.quality && b.quality.grade) || "-",
          reason: b.reason || "",
          reason_code: b.reason_code || "det_fail",
          plate_type: (b.format && b.format.type_name) || "",
          elapsed_ms: Math.round(ms * 10) / 10,
          thumb: d.overlay || d.original || "",
        });
      }
      return reply({ ok: true, scenario, count: rows.length, elapsed_ms: Math.round(elapsed), rows });
    }

    return reply({ ok: false, message: "静态演示未实现该接口：" + api });
  };

  window.HYJJ_STATIC = true;
  window.HYJJ_SAMPLE_BASE = "samples/";
  window.HYJJ_API_BASE = "api";
  window.HYJJ_BANNER_TEXT = "以下 9 张样例 × 4 个场景的识别过程，由本地 Python 引擎真实推理后固化；点样例图可回放，评测页数字来自同一份报告。";
})();
