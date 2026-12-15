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

## 3. 关键文件地图（v3.2）
- `public/index.html` + `public/css/studio.css` + `public/js/*`：零构建模块化 PWA 前端（五大工作区：SKU 产品指挥舱、平面广告工坊、视频广告工坊含**镜头卡片视图 ⇄ 交互式视频节点连线画布 + Live 实时导演监视器（`since_seq` 单调递增增量刷新 / 人工接管暂停 AI / 右侧实时制作过程流点击定位）+ 粗剪连播 + FCP 离线 ZIP 打包**、**类 Notion R2 全域数字资产台（Gallery/Table/Board 三视图 + 智能集合 + 右侧 Side-Peek 血缘与像素 QC 抽屉 + 批量操作与一键撤销）**、AI 引擎矩阵 & CI）。
  - 核心模块：`public/js/views/video_node_graph.js`（项目前缀防冲突节点 ID + `base_revision` 乐观锁防覆盖 + 拖拽/脏节点 Live 保护 + 拖拽连线语义推导）、`public/js/views/asset_explorer.js`（类 Notion R2 DAM 三视图与侧栏检视器）。
- `functions/api/[[route]].js` + `server/*`：Cloudflare Pages Functions 统一后端与 14 引擎可插拔网关（ES Modules，纯 Web Fetch + WebCrypto + D1 + R2，零 Node 专属依赖）。
  - **v3.2 安全与生产加固**：零硬编码密钥/密码（缺失 `AUTH_HMAC_SECRET`/`STUDIO_USERS_JSON` 强制返回 503）、PBKDF2 密码校验 + 登录失败 429 速率限制、Webhook 强制 `job_id + exp + HMAC sig` + fal CDN 白名单、Token 凭据级 AI 身份不可降级（AI 无法调用 `/ai-pause` 或覆盖 `manual_override = 1` 资产，返回 403/409）、图拓扑 `DB.batch()` 原子写 + `graph_revision` 乐观锁、PNG/JPEG/MP4 真实像素与容器时长/音轨 QC 哨兵（黑帧拦截锁定与 FCP 导出）。
  - **主工作流 AI 零粘贴对接**：`POST /api/storyboards/publish`、`GET /api/projects/:id/review-summary`、`GET /api/projects/:id/activity?since_seq=<int>`、`POST /api/projects/:id/ai-pause`、`POST /api/webhooks/fal`。
  - **类 Notion R2 DAM 接口**：`GET /api/assets/query`、`GET /api/assets/detail?key=...`、`PATCH /api/assets/batch`、`POST /api/assets/undo`、`POST /api/assets/claim-batch`、`POST /api/assets/rules/apply`、`POST /api/assets/backfill`、`GET/POST /api/assets/collections`、`GET/POST /api/assets/views`。
- `migrations/0001_init.sql` ~ `0005_v32_hardening_and_dam.sql`：D1 26 张表结构与种子数据（含 `canvas_nodes`/`canvas_edges` 复合主键 `(project_id, id)`、`activity_logs` 单调递增 `seq` 主键、`auth_rate_limits` 以及 7 张类 Notion DAM 表 `asset_tags`/`asset_tag_links`/`asset_relations`/`asset_collections`/`asset_rules`/`asset_views`/`asset_audit_log`）。
- `wrangler.toml`：Cloudflare 绑定配置（D1 `DB`、R2 `ASSETS_BUCKET` 及公开 `[vars]`）。
- `docs/WANGSHU_PROJECT_BIBLE.md`：望舒项目完整业务圣经（品牌、SKU、模特、Notion OS、SOP v3.1、B02-B2_v3 案例）。
- `docs/ARCHITECTURE_AND_API.md`：v3.2 完整接口契约、26 张数据库表定义与 14 大多引擎扩展文档。
- `config/`：品牌规范、透明金标 VI 与手持比例参考 R2 注册表、Notion IDs。

## 4. 部署与验证命令
```bash
# 1. 全量语法校验
for f in functions/api/\[\[route\]\].js server/*.js server/providers/*.js public/sw.js public/js/*.js public/js/views/*.js; do node --check "$f" || exit 1; done

# 2. 新增 D1 迁移时先执行远程迁移
npx wrangler d1 execute wangshu-continuity-db --remote --yes --file=migrations/0005_v32_hardening_and_dam.sql

# 3. 部署到 Cloudflare Pages
npx wrangler pages deploy public --project-name=wangshu-continuity-studio --branch=main --commit-dirty=true
```
