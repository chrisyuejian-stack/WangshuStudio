# WangShu Continuity Studio（望舒连续性审片微调与云端视频化协同台）

面向 **WangShu（望舒）** 商业视觉与短视频生产的 **全云端 PWA 协同工作台**，基于 **Cloudflare Pages + Pages Functions + D1 + R2** 构建，支持手机 / iPad / 桌面多设备随时切换与多人协同，无需依赖任何本地电脑开机。

- **线上生产地址**：`https://wangshu-continuity-studio.pages.dev`
- **认证机制**：基础用户名 + 密码（HMAC-SHA256 Token，不使用 Cloudflare Access）
- **核心引擎**：`Flux Pro Kontext`（fal.ai Queue）+ `Runway Gen-4.5 / Gen-4 Turbo / Aleph 2.0` + `Notion API 2025-09-03` + `Final Cut Pro (.fcpxml v1.10)`

---

## 核心功能一览（v2.0 全云端版）

1. **母板选片与版本树管理**
   - 按项目与镜头（如 `M-A` / `M-B` / `M-C` / `M-D`）展示所有衍生版本树。
   - 支持状态流转（`候选` / `待微调` / `已锁定` / `已淘汰`）、同镜互斥锁定、锁定后自动回写 Notion 素材库 DB 4。
   - 支持多人协同批注与 4 槽位 **AB 同屏连续性对比**。
2. **Flux Kontext 在线微调与云端批量生成**
   - 单图在线微调（一次可出 1~4 张候选）并自动归档 R2、写入 D1 版本树。
   - **云端批量连续性母板生成器**：支持**树状锚定自动接力**（先出 `M-A`，完成后自动接力衍生 `M-B/M-C/M-D`）或**并发直出（4~16 张）**。
   - 浏览器端 Canvas 一键合成 **2×2 审片总图** 并直传 R2 与 Notion。
3. **Runway 视频化任务队列**
   - 支持将单镜或全部已锁定母板一键送入 `Runway Gen-4.5`、`Gen-4 Turbo`（图生视频）或 `Aleph 2.0`（视频换产品/场景），后台轮询完成后自动转存 R2 `.mp4` 并回写 Notion。
4. **Notion 云端同步 & 望舒品牌合规 CI 巡检**
   - 一键同步 Notion 脚本库 PR 与在役签约数字模特（自动过滤已淘汰模特 `EU-02` / `AS-01` / `AS-02`）。
   - 支持一键巡检 Notion「PR待审」脚本并回写状态，也支持在线粘贴草稿即时预检（含否定语境豁免）。
5. **Final Cut Pro 原生 `.fcpxml` 直接下载**
   - 一键生成并下载 FCP v1.10 原生时间轴工程文件（24fps、前 0.45s 解冻帧预裁、多 Take `<audition>` 试演集、俄语 Basic Title 字幕轨及 R2 下载直链注释）。

---

## 仓库目录结构

```text
WangshuStudio/
├── AGENTS.md                        # Antigravity / AI Coding Agent 开发约束与上下文入口
├── README.md                        # 项目总览与部署说明
├── wrangler.toml                    # Cloudflare Pages / D1 / R2 配置
├── .env.example                     # 环境变量清单（不含真实密钥）
├── public/                          # PWA 前端静态文件（index.html, sw.js, manifest.webmanifest, icon.svg）
├── functions/api/[[route]].js       # Cloudflare Pages Functions 全云端后端 API
├── migrations/                      # Cloudflare D1 SQL 迁移脚本
├── config/                          # 品牌规范、VI 透明金标 R2 注册表、手持比例参考与 Notion IDs
├── docs/
│   ├── WANGSHU_PROJECT_BIBLE.md     # 望舒项目全细节圣经（品牌、SKU、模特、SOP v3.1、实战记录）
│   └── ARCHITECTURE_AND_API.md      # 架构设计、数据库 Schema、API 契约与迭代路线图
├── mac-sync/                        # 可选本地推图与密钥同步辅助脚本
└── legacy-mac-scripts/              # 历史 Mac mini Python 参考脚本（已迁入 Cloudflare，仅作归档参考）
```

---

## 快速开发与部署

### 1. 本地预览
```bash
cp .env.example .dev.vars
# 填入本地测试用密钥后启动 Cloudflare Pages 本地模拟
npx wrangler pages dev public --d1=DB --r2=ASSETS_BUCKET
```

### 2. 部署到 Cloudflare Pages
```bash
# 执行 D1 数据库迁移（如新增了 SQL 迁移文件）
npx wrangler d1 execute wangshu-continuity-db --remote --yes --file=migrations/0002_cloud_pipeline.sql

# 配置生产 Secrets（首次或密钥轮换时执行）
npx wrangler pages secret put FAL_KEY --project-name=wangshu-continuity-studio
npx wrangler pages secret put RUNWAYML_API_SECRET --project-name=wangshu-continuity-studio
npx wrangler pages secret put NOTION_TOKEN --project-name=wangshu-continuity-studio
npx wrangler pages secret put AUTH_HMAC_SECRET --project-name=wangshu-continuity-studio
npx wrangler pages secret put STUDIO_USERS_JSON --project-name=wangshu-continuity-studio

# 发布上线（Secrets 变更后需重新 deploy 生效）
npx wrangler pages deploy public --project-name=wangshu-continuity-studio --branch=main --commit-dirty=true
```
