# 架构说明、API 契约与 Antigravity 迭代路线图

## 1. Cloudflare 云端资源清单

| 资源类型 | 名称 / 绑定 | 说明 |
| --- | --- | --- |
| Cloudflare Pages | `wangshu-continuity-studio` | 生产域名 `https://wangshu-continuity-studio.pages.dev` |
| Cloudflare D1 | `wangshu-continuity-db` (binding: `DB`) | UUID `e77d9eb9-f810-434b-a375-9413469a03aa`（APAC） |
| Cloudflare R2 | `beauty-content-hub` (binding: `ASSETS_BUCKET`) | 公开访问域 `https://pub-cb8085d07cfe416b8c57376aa354818b.r2.dev` |

---

## 2. D1 数据表结构（7 张表）

1. `projects`：脚本项目列表（关联 `notion_page_id`、签约模特、`sheet_r2_url`）
2. `shots`：每个项目的分镜锚点槽位（`M-A` / `M-B` / `M-C` / `M-D`、`lip_state`、`default_motion_prompt`、`edit_duration`）
3. `variants`：母板版本树（`version`、`parent_variant_id`、`r2_url`、`prompt`、`status`: `candidate | needs_tweak | locked | rejected`、`locked_by`、`notion_asset_id`）
4. `comments`：按 `variant_id` 维度的多人协同批注
5. `jobs`：异步任务队列（`job_type`: `image_tweak | batch_master | runway_i2v | runway_aleph2`；`status`: `WAITING_ANCHOR | QUEUED | RUNNING | SUCCEEDED | FAILED`）
6. `signed_models`：在役签约数字模特注册表（`code`、`title`、`angles_json`、`primary_r2_url`）
7. `ci_reports`：品牌合规 CI 巡检历史记录

---

## 3. 后端 REST API 契约（`functions/api/[[route]].js`）

除 `/api/auth/login` 外，其余接口均需请求头 `Authorization: Bearer <token>`。

| 方法与路由 | 功能说明 |
| --- | --- |
| `POST /api/auth/login` | 用户名 + 密码登录，签发 7 天有效 HMAC-SHA256 Token |
| `GET /api/auth/me` | 校验当前会话并返回 `user` 与 `cloudStatus` |
| `GET /api/cloud/status` | 返回 D1 / R2 / FAL / Runway / Notion 密钥就绪状态（不泄露密文） |
| `GET /api/bootstrap?project_id=...` | 一次性拉取项目列表、镜头、版本树、批注、任务队列、签约模特库与 CI 记录 |
| `POST /api/variants/status` | 更新母板状态；设为 `locked` 时同镜互斥解锁旧版并自动回写 Notion DB 4 |
| `POST /api/comments` | 新增多人协同批注 |
| `POST /api/tweak` | 基于指定母板提交 1~4 张 Flux Kontext 在线微调队列任务 |
| `POST /api/video` | 提交 Runway `gen4.5` / `gen4_turbo` 图生视频或 `aleph2` 视频换物任务 |
| `POST /api/jobs/poll` | 轮询推进 `QUEUED`/`RUNNING` 任务；成片自动转存 R2；若 `M-A` 锚点完成则自动唤醒 `WAITING_ANCHOR` 子镜头 |
| `POST /api/notion/sync` | 从 Notion 拉取在役签约模特与全部脚本 PR 写入 D1（自动过滤淘汰模特） |
| `POST /api/ci/run` | 支持 `mode: "text"` 即时预检或 `mode: "notion"` 巡检「PR待审」并回写 Notion |
| `POST /api/projects/batch-generate` | 树状锚定自动接力或并发批量生成 4~16 张连续性母板 |
| `POST /api/projects/upload-sheet` | 接收浏览器 Canvas 合成的 2×2 总图 Base64，直传 R2 并回写 Notion |
| `GET/POST /api/export-fcpxml` | `format=json` 返回工程配置，`format=xml` 直接下载 FCP v1.10 `.fcpxml` 文件 |
| `POST /api/ingest` | 兼容保留的外部批量入库接口 |

---

## 4. 第三方 REST API 实测契约（勿随意改版本头）

- **fal.ai Flux Pro Kontext Queue**：
  - 提交：`POST https://queue.fal.run/fal-ai/flux-pro/kontext`，Header `Authorization: Key <FAL_KEY>`
  - 轮询：`GET <status_url>` 直到 `status === "COMPLETED"`，再 `GET <response_url>` 读取 `images[0].url`
- **Runway API**：
  - Base：`https://api.dev.runwayml.com`
  - Headers：`Authorization: Bearer <RUNWAYML_API_SECRET>` + `X-Runway-Version: 2024-11-06`
  - 图生视频：`POST /v1/image_to_video`（`model`: `"gen4.5"` | `"gen4_turbo"`, `promptImage`, `promptText`, `duration`, `ratio`: `"720:1280"`）
  - 视频换物：`POST /v1/video_to_video`（`model`: `"aleph2"`, `videoUri`, `promptText`, `keyframes: [{ uri, seconds: 0 }]`）
  - 轮询：`GET /v1/tasks/{id}`（`PENDING` | `RUNNING` | `SUCCEEDED` | `FAILED`，成片在 `output[0]`）
- **Notion API**：
  - Header：`Notion-Version: 2025-09-03`
  - 查询数据源：`POST https://api.notion.com/v1/data_sources/{data_source_id}/query`

---

## 5. 推荐的 Antigravity 后续迭代方向（Phase 2 / Phase 3）

1. **前端工程化拆分（可选）**：当前 `public/index.html` 为零构建单文件（Tailwind CDN + 原生 JS），非常适合快速改 UI；若后续模块增多，可在 Antigravity 中平滑迁移到 Vite + React/Vue，保持 `pages_build_output_dir` 与 `/api/*` 契约不变。
2. **自定义分镜增删改 & Prompt 模板库**：支持在 UI 中自由增删镜头（不止 4 镜）、拖拽排序、保存望舒常用镜头 Prompt 预设（如 100mm 唇部微距、手握 WS-LIP-001 抽拉特写）。
3. **版本树可视化图谱（Tree View）**：将 `parent_variant_id` 渲染成可缩放的树状节点视图，一眼看清 `M-A → M-B v1 → v2 → v3` 的衍生脉络。
4. **一键打包 FCPXML + MP4 素材包（ZIP）**：在浏览器端用 JSZip 拉取各镜锁定 MP4 与 `.fcpxml` 打包成单个 `.zip`，解压后直接双击 `.fcpxml` 零路径重连进 Final Cut Pro。
5. **ElevenLabs 俄语配音 & 音效轨集成**：在云端生成俄语旁白与 Foley 音效（如磁吸开盖声、高跟鞋回响）直接写入 `.fcpxml` 的 `lane="-1"` / `lane="-2"` 音轨。
6. **Cloudflare Cron Triggers 定时任务**：增加独立 Worker Cron，每 15 分钟自动巡检 Notion「PR待审」执行 CI 并自动推进未完成的 Runway 轮询。
