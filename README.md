# 小鑫的作品小屋 · luzhaoxin-portfolio

卢朝鑫的个人作品集。纯静态站点，直接由 GitHub Pages 托管：https://lumighui.github.io/luzhaoxin-portfolio/

## 结构

```
index.html          主站入口（React 打包产物）
assets/             主站 JS / CSS
media/              主站图片与背景视频
ai/                 「我和我的 AI 们」互动子站
mlp/                「出门决策机」MLP 演示
huoyan/             「火眼金睛」车牌识别工作台（浏览器端识别引擎版）
```

## 说明

- 主站内容（板块、作品、简介）已打包进 `assets/index-*.js`，不依赖后端即可渲染。
- `huoyan/` 的识别在访客浏览器里用纯 JavaScript 引擎实时完成（`engine.js` + `templates.js`），图片不上传；`data/results/*.json` 只作内置 9 张样例的参考结果对照，不参与实时识别。
- 站内路由为 hash 路由（`#/works`、`#/about`），GitHub Pages 无需额外配置 404 回退。
- 「编辑」功能依赖云端鉴权，静态部署下走不通，入口已在 `index.html` 里用 CSS 隐藏（改内容＝重新导出代码再推一次）。
