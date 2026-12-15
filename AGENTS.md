# AGENTS.md — Antigravity / AI Coding Agent 迭代指南

本项目是 **WangShu（望舒）连续性审片微调与全云端视频化协同工作台（WangShu Continuity Studio）**。
在你对本仓库进行任何功能迭代之前，请先阅读以下硬性约束与上下文，确保所有修改严格符合望舒品牌美学与生产架构。

## 1. 不可违背的架构与产品约束
1. **认证方式**：必须保持**基础用户名 + 密码登录**（`STUDIO_USERS_JSON` + WebCrypto HMAC-SHA256 Token），**严禁引入 Cloudflare Access**。
2. **全云端无本地电脑依赖**：核心业务全部运行在 **Cloudflare Pages + Pages Functions (`functions/api/[[route]].js`) + D1 (`wangshu-continuity-db`) + R2 (`beauty-content-hub`)**，不要把新功能做成必须依赖线下 Mac mini 才能运行的本地脚本。
3. **中文界面与品牌美学**：
   - 全站 UI、提示词标签、报错信息统一使用**简体中文**。
   - 视觉体系延续望舒高定暗调：暖黑底 `#151210` / `#1A1613` + 暖象牙瓷白 `#F4EBDE` + 香槟亮金 `#DEBA76` + 经典正红 `#9E1B24`。
4. **安全红线**：严禁将任何 `FAL_KEY`、`RUNWAYML_API_SECRET`、`NOTION_TOKEN`、`CLOUDFLARE_API_TOKEN` 写入代码库或前端 HTML；所有第三方调用必须经由 `functions/api/[[route]].js` 服务端环境变量 `env.*` 转发。

## 2. 望舒品牌与 AI 生成红线（写 Prompt / CI / 模特逻辑必读）
- **品牌定位**：面向俄罗斯与中亚市场的中高档新中式彩妆（现代东方奢侈美学）。
- **绝对禁词**：`古装`、`汉服`、`发冠`、`花钿`、`影楼`、`红灯笼`、`亚克力`、`未定稿纸盒`、`100%不掉色`、`治疗唇炎`（CI 巡检需保留否定语境豁免，如“不使用古装”不误报）。
- **签约数字模特**：仅允许使用 `EU-03`（Mila）、`EU-01`（Alina）、`AS-03`（Yue）；**严禁出现或拉取已淘汰模特** `EU-02`、`AS-01`、`AS-02`。
- **EU-03 Mila 硬性锁脸约束**：所有涉及 `EU-03` 的生图 / 微调提示词必须自动注入：
  `Smooth, gently rounded natural chin with NO chin cleft and NO chin dimple.`
- **Flux Kontext 安全过滤避坑**：特写/微距镜头避免使用 `"extreme intimate ... lips parted"` 等易触发黑图误杀的词汇，改用 `"Luxury cosmetics editorial 100mm macro close-up portrait"` 风格的干净美妆杂志描述。
- **Hero SKU `WS-LIP-001` 物理尺寸**：`20.5×20.5×68.5 mm` 暖象牙瓷白 `#F4EBDE` 方管 + `12 mm` 镜面亮金圆顶旋钮（总高 `80.5 mm`，3.93:1 细长比例），正面 `#DEBA76` 香槟金梅花与单框「望舒」印章、`WANGSHU` 衬线字标。

## 3. 关键文件地图
- `public/index.html` + `public/css/studio.css` + `public/js/*`：零构建模块化 PWA 前端（五大工作区：SKU 产品指挥舱、平面广告工坊、视频广告工坊、Notion×R2 全域资产总览、AI 引擎矩阵 & CI）。
- `functions/api/[[route]].js` + `server/*`：Cloudflare Pages Functions 统一后端与可插拔多 AI 引擎网关（ES Modules，纯 Web Fetch + WebCrypto + D1 + R2，零 Node 专属依赖）。
- `migrations/0001_init.sql`、`0002_cloud_pipeline.sql`、`0003_sku_creative_os.sql`：D1 数据库结构与种子数据。
- `wrangler.toml`：Cloudflare 绑定配置（D1 `DB`、R2 `ASSETS_BUCKET` 及公开 `[vars]`）。
- `docs/WANGSHU_PROJECT_BIBLE.md`：望舒项目完整业务圣经（品牌、SKU、模特、Notion OS、SOP v3.1、B02-B2_v3 案例）。
- `docs/ARCHITECTURE_AND_API.md`：接口文档、14 张数据库表定义、多引擎扩展契约。
- `config/`：品牌规范、透明金标 VI 与手持比例参考 R2 注册表、Notion IDs。

## 4. 部署与验证命令
```bash
# 1. 语法校验
node --input-type=module --check < functions/api/\[\[route\]\].js

# 2. 新增 D1 迁移时先执行远程迁移
npx wrangler d1 execute wangshu-continuity-db --remote --yes --file=migrations/000X_xxx.sql

# 3. 部署到 Cloudflare Pages
npx wrangler pages deploy public --project-name=wangshu-continuity-studio --branch=main --commit-dirty=true
```
