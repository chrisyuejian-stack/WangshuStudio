# WangShu Creative OS v3.0（望舒 SKU 全域媒资与商业广告图文/视频协同总控台）

面向 **WangShu（望舒）** 商业平面视觉与短视频微电影生产的 **全云端 PWA 创意总控台（v3.0）**，基于 **Cloudflare Pages + Pages Functions + D1 + R2** 构建，以 **SKU 数字孪生** 为核心组织单位，打通 **Notion 6 大数据库双向同步**、**Cloudflare R2 全桶可视化管理** 与 **可插拔多 AI 引擎网关**。

- **线上生产地址**：`https://wangshu-continuity-studio.pages.dev`
- **认证机制**：基础用户名 + 密码（`STUDIO_USERS_JSON` + WebCrypto HMAC-SHA256 Token，严禁引入 Cloudflare Access）
- **已接入算力矩阵**：
  - **图像创作与处理（`FAL_KEY`）**：`Flux Pro Kontext`（单图连续性微调）、`Flux Kontext Max Multi`（**模特 + SKU 产品多参考图同框融合**）、`BiRefNet v2`（商品高精抠透明底）、`Clarity Upscaler`（4K 高清纹理放大）
  - **视频创作与替换（`RUNWAYML_API_SECRET` + `FAL_KEY`）**：`Runway Gen-4.5`、`Runway Gen-4 Turbo`、`Runway Aleph 2.0`（真品实拍换场景/换产品）、`可灵 Kling 3.0 Pro`（手部持管稳定度 & 首尾帧过渡）、`Google Veo 3.1 Fast`
  - **配音、拟音与导演编排（可选扩展）**：`ElevenLabs Multilingual v2`（俄语高定旁白）、`ElevenLabs Foley`（开盖阻尼/环境音效）、`望舒 AI 创意分镜导演`（内置常驻 + 可选 OpenAI 增强）

---

## 五大核心工作区（v3.0）

1. **SKU 产品指挥舱（SKU Digital Twin）**
   - 统一维护每个 SKU（如 `WS-LIP-001`）的物理尺寸与比例锁（`3.93:1` 暖象牙瓷白 `#F4EBDE` + `12mm` 镜面亮金圆顶）、色号矩阵、官方母版白底图、手持 80.5mm 真实尺度参考图及品牌透明 VI 鎏金字标/朱红印章，支持新建 SKU 并反向同步至 Notion。
2. **平面广告工坊（Ad Image Studio）**
   - 可视化勾选「签约模特各角度锁脸图 + SKU 白底/手持尺度图」（最多 4 图融合）生成高定海报与电商静物大片。
   - 内置 **品牌透明 VI & 俄语海报落版合成台**，实时叠加透明 `WANGSHU` 鎏金字标或印章与俄语衬线文案，一键归档 R2 并锁定入库 Notion DB 4。
3. **视频广告工坊（Ad Video Studio）**
   - 突破固定 4 镜限制，支持**自由 N 镜动态增删与排序**、单镜俄语字幕设置、产品出镜物理锚点注入、树状锚定自动接力批量母板生成及 4 槽位 AB 同屏比对。
   - 支持同镜多视频引擎试拍，**网页内直接内嵌 `<video>` 多 Take 播放与主选 Take 锁定**，一键导出含俄语字幕轨、透明金标层与配音轨的 **Final Cut Pro v1.10 `.fcpxml`** 原生工程。
4. **全域资产总览（Notion × R2 Unified Explorer）**
   - **R2 存储桶全景浏览器**：实时遍历 `beauty-content-hub` 物理目录树，自动执行 R2 × D1 × Notion **三态对账**（已关联 SKU/企划、注册表资产、未归档孤儿资产），支持流式播放视频/音频、本地文件直传 R2 及孤儿资产一键认领。
   - **Notion 6 大库全景透视**：一站式查看并双向同步 SKU 产品库、脚本企划库（含展开完整正文）、AI 素材库 DB 4、签约模特库 DB 7（5 视角完整画廊）、参考灵感库及工作日志/SOP 总控文档。
5. **AI 引擎矩阵 & 望舒品牌合规 CI**
   - 实时展示全部可插拔 AI 引擎状态、全局异步生成队列及望舒品牌红线 CI 巡检台（自动拦截 10 大禁词与淘汰模特，保留否定语境前 12 字豁免）。

---

## 仓库目录结构

```text
WangshuStudio/
├── AGENTS.md                        # Antigravity / AI Coding Agent 开发红线与上下文入口
├── README.md                        # 项目总览与部署说明
├── wrangler.toml                    # Cloudflare Pages / D1 / R2 与 Notion 数据源配置
├── .env.example                     # 本地调试环境变量模板（不含真实密钥）
├── functions/api/[[route]].js       # Cloudflare Pages Functions 统一路由入口
├── server/                          # 后端模块化核心库（零构建纯 ES Modules）
│   ├── auth.js                      # HMAC-SHA256 账号密码鉴权与云端状态检查
│   ├── guardrails.js                # 品牌禁词 CI + EU-03 锁脸 + SKU 物理锚点编译器 + AI 导演
│   ├── notion_hub.js                # Notion 6 大数据源双向分页同步引擎
│   ├── r2_explorer.js               # R2 全桶扫描、上传与三态对账引擎
│   ├── fcpxml_builder.js            # Final Cut Pro v1.10 多轨工程生成器
│   └── providers/registry.js        # 可插拔多 AI 引擎网关（fal / Runway / ElevenLabs / Director）
├── public/                          # 零构建模块化 PWA 前端（原生 Vanilla CSS + ES Modules）
│   ├── index.html                   # 语义化应用外壳与抽屉/弹窗
│   ├── css/studio.css               # 望舒黑金瓷白高定设计系统
│   └── js/                          # 状态管理与五大工作区视图模块
├── migrations/                      # Cloudflare D1 SQL 迁移脚本 (0001 ~ 0003)
├── config/                          # 品牌规范、VI 透明金标、手持比例参考与 Notion IDs
└── docs/                            # 望舒项目圣经 (Project Bible) 与 API 架构文档
```

---

## 本地调试与生产部署

### 1. 本地全云端模拟预览（Pages Functions + 本地 D1 + 本地 R2）
```bash
# 初始化本地 D1 迁移（首次运行）
npx wrangler d1 execute wangshu-continuity-db --local --yes --file=migrations/0001_init.sql
npx wrangler d1 execute wangshu-continuity-db --local --yes --file=migrations/0002_cloud_pipeline.sql
npx wrangler d1 execute wangshu-continuity-db --local --yes --file=migrations/0003_sku_creative_os.sql

# 可选：复制环境变量模板填入测试密钥
cp .env.example .dev.vars

# 启动本地模拟服务（前端自动探测 /api/health 并进入 D1+R2 云端协同模式）
npx wrangler pages dev public --port 8788
```

### 2. 部署到 Cloudflare Pages 生产环境
```bash
# 1. 语法校验
for f in functions/api/\[\[route\]\].js server/*.js server/providers/*.js public/js/*.js public/js/views/*.js; do node --check "$f"; done

# 2. 执行远程 D1 v3.0 迁移
npx wrangler d1 execute wangshu-continuity-db --remote --yes --file=migrations/0003_sku_creative_os.sql

# 3. 发布上线
npx wrangler pages deploy public --project-name=wangshu-continuity-studio --branch=main --commit-dirty=true
```
