# 小鑫的作品小屋 · luzhaoxin-portfolio

卢朝鑫的个人作品集。纯静态站点，直接由 GitHub Pages 托管：https://lumighui.github.io/luzhaoxin-portfolio/

## 结构

```
index.html          主站入口（React 打包产物）
assets/             主站 JS / CSS
media/              主站图片与背景视频
ai/                 「我和我的 AI 们」互动子站
mlp/                「出门决策器」网站（四页：首页 / 决策器 / 模型 / 验证）
plate/              「车牌识别」雨雪天三视角复核网站（六页：首页/工作台/方法/实验/失败墙/附录）
```

## 说明

- 主站内容（板块、作品、简介）已打包进 `assets/index-*.js`，不依赖后端即可渲染。
- `plate/` 是课程项目「雨雪天车牌识别：三视角分歧 → 转人工复核」的静态站点（原「火眼金睛」位，12-24 替换）；纯前端、无后端，工作台回放 `assets/data.js` 里已有的逐图预测，不处理上传新图；数字与 `data/eval` 同源，六页均可从 `plate/index.html` 进入，也可在作品页 iframe 内互跳。
- `mlp/` 是课程项目「出门决策器 · MLP 多层感知机」的静态站点（原「MLP 多层感知机」位，12-24 替换）；15 → 20 → 10 → 1 网络的权重内嵌在 `decision.html`，浏览器内纯前端推理，无后端；四页可从 `mlp/index.html` 进入，也可在作品页 iframe 内互跳。
- 站内路由为 hash 路由（`#/works`、`#/about`），GitHub Pages 无需额外配置 404 回退。
- 「编辑」功能依赖云端鉴权，静态部署下走不通，入口已在 `index.html` 里用 CSS 隐藏（改内容＝重新导出代码再推一次）。
