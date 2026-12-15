# 架构说明、API 契约与可扩展 AI 引擎接入指南（v3.0）

## 1. Cloudflare 全云端资源清单

| 资源类型 | 名称 / 绑定 | 说明 |
| --- | --- | --- |
| Cloudflare Pages | `wangshu-continuity-studio` | 生产域名 `https://wangshu-continuity-studio.pages.dev`（静态目录 `public/`） |
| Cloudflare Pages Functions | `functions/api/[[route]].js` + `server/*` | 纯 Web 标准 ES Modules，零 Node 专属依赖 |
| Cloudflare D1 | `wangshu-continuity-db` (binding: `DB`) | UUID `e77d9eb9-f810-434b-a375-9413469a03aa` |
| Cloudflare R2 | `beauty-content-hub` (binding: `ASSETS_BUCKET`) | 公开访问域 `https://pub-cb8085d07cfe416b8c57376aa354818b.r2.dev` |

---

## 2. D1 数据表结构（14 张表，兼容 v2.0 平滑演进）

### A. SKU 数字孪生与标准参考底座
1. `skus`：SKU 主档案（`id`/`code` 如 `WS-LIP-001`、中俄双语名称、色号列表 `shades_json`、物理参数 `specs_json`、AI 强制注入物理锚点 `prompt_anchor`、卖点与 Notion 映射）
2. `sku_assets`：SKU 标准参考资产与全局透明品牌 VI（`asset_role`: `packshot | handheld_ref | swatch | brand_vi | moodboard`，`sku_id` 为具体 SKU 或 `GLOBAL_VI`）

### B. 双轨广告企划制作流（平面 `image` + 视频 `video`）
3. `projects`：广告企划 / 视频脚本（`sku_id`、`campaign_type`: `image | video`、`aspect_ratio`、`model_id`、`script_body`、`subtitles_json`、`vi_overlay_key`、`sheet_r2_url`）
4. `shots`：动态 N 镜视频分镜或平面广告版位（`include_product`、`product_ref_url`、`ru_subtitle`、`edit_duration`、`locked_video_job_id`）
5. `variants`：图像/海报/母板版本树（`sku_id`、`media_type`: `image | transparent_png | composited_ad`、`ref_urls_json` 多参考图溯源、`status`: `candidate | needs_tweak | locked | rejected`）
6. `comments`：多人协同审片批注
7. `jobs`：统一多引擎异步任务队列（`WAITING_ANCHOR | QUEUED | RUNNING | SUCCEEDED | FAILED`）

### C. Notion 6 大库双向镜像 & R2 全桶三态对账
8. `signed_models`：签约数字模特多角度基准库（`EU-03`、`EU-01`、`AS-03`，自动拦截淘汰模特）
9. `notion_assets`：Notion AI 素材库（DB 4）双向镜像表
10. `notion_references`：Notion 视觉参考与灵感库镜像表
11. `notion_worklogs`：Notion 工作日志库镜像表
12. `notion_docs`：Notion 三大顶层规范文档（`00 Master` / `01 Roles` / `02 SOP v3.1`）正文缓存
13. `r2_objects`：Cloudflare R2 全桶扫描索引与三态对账表（`link_status`: `linked | cataloged | orphan`）
14. `ci_reports`：望舒品牌红线 CI 巡检记录

---

## 3. 后端 REST API 契约（`functions/api/[[route]].js`）

除 `GET /api/health` 与 `POST /api/auth/login` 外，其余接口均需请求头 `Authorization: Bearer <token>`（HMAC-SHA256 签名，无 Cloudflare Access）。

| 方法与路由 | 功能说明 |
| --- | --- |
| `GET /api/health` | 公开健康探针，支持线上 Pages 与本地 `wrangler pages dev` 自动识别云端模式 |
| `POST /api/auth/login` | 基础用户名 + 密码登录，签发 7 天 HMAC-SHA256 Token |
| `GET /api/auth/me` / `GET /api/cloud/status` | 返回当前用户、云端密钥就绪状态与可插拔 AI 引擎目录 |
| `GET /api/providers/catalog` | 获取全部已注册 AI 工具列表、能力标签、参数规格与密钥状态 |
| `GET /api/bootstrap?sku_id=...&project_id=...` | 拉取 SKU 档案、标准参考图、双轨企划、分镜/版位、版本树、任务、模特与统计 |
| `POST /api/skus/upsert` | 新建或编辑 SKU 数字孪生档案（含品牌 CI 校验 + 自动反向同步 Notion SKU 库） |
| `POST /api/skus/assets` / `DELETE /api/skus/assets` | 绑定/直传或移除 SKU 标准参考图与品牌透明 VI |
| `POST /api/projects/upsert` | 在指定 SKU 下新建/更新平面或视频企划（AI 导演自动初始化版位/分镜 + 反向同步 Notion 脚本库） |
| `POST /api/assist/plan` | 调用望舒 AI 创意导演按 SKU 物理锚点生成合规分镜/版位、俄语字幕与摄影 Prompt |
| `POST /api/shots/upsert` / `reorder` / `delete` / `lock-video` | 动态 N 镜/版位增删改、排序及设定本镜主选视频 Take |
| `POST /api/generate` | **统一多引擎生成网关**：支持多参考图人货融合、单图编辑、透明抠图、4K 放大、多引擎生视频、俄语配音与拟音 |
| `POST /api/tweak` / `POST /api/video` / `POST /api/projects/batch-generate` | 单图/融合微调、视频提交及树状锚定自动接力批量生图 |
| `POST /api/images/upload-composited` | 上传浏览器 Canvas 合成的品牌透明 VI + 俄语标题定稿海报直存 R2 并同步 Notion DB 4 |
| `POST /api/projects/upload-sheet` | 上传连续性审片总图直存 R2 并同步 Notion |
| `POST /api/jobs/poll` | 推进异步队列、成片自动归档 R2、双向更新 Notion DB 4 并唤醒树状子镜头 |
| `GET /api/assets/overview` | 一次性返回 R2 全桶目录树/三态对账明细与 Notion 6 大库全景数据 |
| `GET /api/r2/browse` / `POST /api/r2/reindex` / `upload` / `claim` | R2 存储桶实时遍历对账、本地媒体直传 R2、孤儿文件一键认领绑定至 SKU 与 Notion |
| `POST /api/notion/sync` | 全量分页拉取 Notion 6 大数据库 + 3 篇总控文档，并与 R2 交叉对账 |
| `POST /api/ci/run` | 在线文本即时品牌红线预检（含否定前 12 字豁免）或 Notion「PR待审」批量巡检回写 |
| `GET/POST /api/export-fcpxml` | 导出 Final Cut Pro v1.10 `.fcpxml`（含主选 Take `<audition>`、俄语字幕轨、透明金标轨与配音轨） |
| `POST /api/ingest` | JSON 批量清单直接落库 D1 接口 |

---

## 4. 如何接入新的第三方 AI 工具（插件化扩展指南）

打开 [`server/providers/registry.js`](../server/providers/registry.js)，在 `PROVIDERS` 数组中新增一个对象即可（前端引擎下拉框、引擎矩阵卡片与异步轮询队列会自动识别，无需改路由架构）：

1. 声明 `id`（如 `"vendor:model-name"`）、`capability`（`image.edit` / `image.multi_ref` / `image.utility` / `video.i2v` / `video.v2v` / `audio.tts` / `audio.sfx`）、`mediaOutput` 与服务端密钥变量名 `secretKey`。
2. 实现 `async submit(env, input)`：发起第三方 REST 请求，返回 `{ mode: "async", externalId, statusUrl, responseUrl }` 或同步落盘 `{ mode: "sync_done", r2Url }`。
3. 实现 `async poll(env, job)`：查询任务进度并在完成时返回 `{ status: "SUCCEEDED", remoteUrl, ext, contentType }`，系统会自动完成 R2 归档、D1 版本树入库与 Notion DB 4 回写。
