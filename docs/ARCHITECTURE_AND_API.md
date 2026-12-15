# 架构说明、API 契约与可扩展 AI 引擎接入指南（v3.1）

## 1. Cloudflare 全云端资源清单

| 资源类型 | 名称 / 绑定 | 说明 |
| --- | --- | --- |
| Cloudflare Pages | `wangshu-continuity-studio` | 生产域名 `https://wangshu-continuity-studio.pages.dev`（静态目录 `public/`） |
| Cloudflare Pages Functions | `functions/api/[[route]].js` + `server/*` | 纯 Web 标准 ES Modules，零 Node 专属依赖 |
| Cloudflare D1 | `wangshu-continuity-db` (binding: `DB`) | UUID `e77d9eb9-f810-434b-a375-9413469a03aa` |
| Cloudflare R2 | `beauty-content-hub` (binding: `ASSETS_BUCKET`) | 公开访问域 `https://pub-cb8085d07cfe416b8c57376aa354818b.r2.dev` |

---

## 2. D1 数据表结构（18 张表，兼容 v2.0 → v3.0 → v3.1 平滑迁移）

### A. SKU 数字孪生与标准参考底座
1. `skus`：SKU 主档案（`id`/`code` 如 `WS-LIP-001`、中俄双语名称、色号 `shades_json`、物理参数 `specs_json`、强制注入锚点 `prompt_anchor`、Notion 映射）
2. `sku_assets`：SKU 标准参考资产与全局透明品牌 VI（`packshot | handheld_ref | swatch | brand_vi | moodboard`）

### B. 双轨广告企划、视频节点画布、Live 导演监视器与人工接管（v3.1 新增 4 表 + 运营/接管保护字段）
3. `projects`：广告企划 / 视频脚本（`sku_id`、`campaign_type`: `image | video`、`aspect_ratio`、`model_id`、`script_body`、`subtitles_json`、`vi_overlay_key`、**`ai_paused`**：`0 | 1` 人工接管暂停 AI 标志）
4. `shots`：动态 N 镜视频分镜或平面版位（`include_product`、`product_ref_url`、`ru_subtitle`、`edit_duration`、`locked_video_job_id`）
5. `variants`：母板/广告图版本树（含 v3.1 扩展字段：`seed`、`estimated_cost_usd`、`qc_status`: `ok | black_frame | warning`、`take_role`、**`manual_override`**：`0 | 1` 人工锁定保护）
6. `comments`：多人协同审片批注
7. `jobs`：统一多引擎异步任务队列（含 v3.1 扩展字段：`seed`、`estimated_cost_usd`、`qc_status`、`take_role`: `primary | audition | candidate`、**`manual_override`**：`0 | 1` 人工指定保护）
8. **`canvas_nodes`（v3.1 新增）**：视频节点连线画布节点持久化（`id, project_id, node_type (model_ref | sku_ref | master_image | video_clip | audio_clip | fcp_output), ref_id, label, pos_x, pos_y, config_json, updated_at`）
9. **`canvas_edges`（v3.1 新增）**：节点语义连线持久化（`id, project_id, source_node_id, target_node_id, edge_type (anchor_derive | first_frame | last_frame | extend_from | product_ref | audio_track | sequence_next), sort_order, created_at`）
10. **`prompt_presets`（v3.1 新增）**：望舒高定高频 Prompt 预设词库（`id, category, title, prompt_text, scope (image | video | global), created_at`）
11. **`activity_logs`（v3.1 新增）**：Live 实时导演监视器过程流日志（`id, project_id, actor (chris | director | editor | ai-director), action_type (storyboard_publish | edge_connect | batch_submit | image_ready | video_submit | video_ready | take_selected | human_override | ai_paused), target_type, target_id, summary, detail_json, created_at`）

### C. Notion 6 大库双向镜像 & R2 全桶三态对账
12. `signed_models`：签约数字模特多角度基准库（仅限 `EU-03` / `EU-01` / `AS-03`）
13. `notion_assets`：Notion AI 素材库（DB 4）双向镜像表
14. `notion_references`：Notion 视觉参考与灵感库镜像表
15. `notion_worklogs`：Notion 工作日志库镜像表
16. `notion_docs`：Notion 三大顶层规范文档（`00 Master` / `01 Roles` / `02 SOP v3.1`）缓存
17. `r2_objects`：Cloudflare R2 全桶扫描索引与三态对账表（`linked | cataloged | orphan`）
18. `ci_reports`：望舒品牌红线 CI 巡检记录

---

## 3. 后端 REST API 契约（`functions/api/[[route]].js`）

除 `GET /api/health`、`GET /api/r2/proxy`、`POST /api/webhooks/fal`（HMAC 签名校验）与 `POST /api/auth/login` 外，其余接口均需请求头 `Authorization: Bearer <token>`（内部专用用户名 + 密码鉴权，无 Cloudflare Access）。AI 导演自动推进调用时需携带请求头 `X-Actor: ai-director`：若项目 `ai_paused === 1` 将返回 `409 Conflict`（「主理人已开启人工接管，请等待恢复」）；若目标镜头已有 `manual_override = 1` 的主理人锁定母板或主 Take，AI 严禁覆盖锁定状态，只能以普通 `candidate` 候选追加。

### 基础与鉴权
| 方法与路由 | 功能说明 |
| --- | --- |
| `GET /api/health` | 公开健康探针（返回 `version: "3.1.0"` 与 D1/R2 绑定状态） |
| `GET /api/r2/proxy?url=...` | 同源 R2 媒体 CORS 安全代理（仅白名单望舒 R2 桶，支撑视频截帧、海报落版与 FCP 离线 ZIP） |
| `POST /api/auth/login` / `GET /api/auth/me` | 用户名 + 密码登录签发 7 天 HMAC-SHA256 Token；返回用户信息、密钥状态与 14 引擎目录 |
| `GET /api/bootstrap?sku_id=...&project_id=...` | 拉取 SKU、参考图、企划、分镜、版本树、任务、模特、**Prompt 预设库 `presets`**、**成本汇总 `costSummary`** 与 **实时过程流 `activityLogs`** |

### AI 导演 ↔ Studio 零粘贴双向同步、节点画布与 Live 实时监视器（v3.1 核心新增）
| 方法与路由 | 功能说明 |
| --- | --- |
| `POST /api/storyboards/publish` | 外部 AI 导演直推结构化分镜包：① `ai_paused` 守卫 & 品牌 CI 校验；② JSON 归档 R2 `storyboards/{project_id}/{ts}.json`；③ 幂等写入 D1 `projects` + `shots`；④ 同步 Notion 脚本库并写入 `activity_logs` |
| `GET /api/projects/:id/review-summary` | 返回项目结构化审片摘要（各镜锁定母板、待微调版本、R2 直链、Prompt、全部批注、主 Take / 试演集、累计费用，以及 **`ai_paused` 与 `human_overrides` 人工接管锁定清单**），供主工作流 AI 直接读取反馈 |
| `GET /api/projects/:id/activity?since=<iso_ts>` | Live 实时导演监视器增量同步接口（前端每 5 秒静默轮询最新 `activity_logs`、任务状态、`ai_paused`、节点/连线与费用汇总） |
| `POST /api/projects/:id/ai-pause` | 一键切换项目 `ai_paused`（`0` / `1`）并写入 `activity_logs`（开启后带 `X-Actor: ai-director` 的写接口返回 `409 Conflict`） |
| `GET /api/projects/:id/graph` | 读取 `canvas_nodes` 与 `canvas_edges`；若为空则自动合成从左到右的 SOP v3.1 初始节点拓扑 |
| `POST /api/projects/:id/graph` | 持久化画布节点坐标与语义连线，并自动对新增连线写入 `edge_connect` 过程流日志 |
| `POST /api/jobs/take-role` | 切换视频 Take 角色（`primary` 同镜互斥自动将旧主 Take 降为 `audition` / `audition` / `candidate`）；人类操作自动置 `manual_override = 1`，AI 禁止覆盖人工锁定主 Take |
| `POST /api/variants/from-frame` | 接收浏览器视频当前帧无损 PNG，直存 R2 `drafts/extracted_frames/`、写入 `variants`（人类抽帧置 `manual_override = 1`）、同步 Notion DB 4 并自动在节点画布新增带血缘连线的 `master_image` 节点 |
| `GET/POST/DELETE /api/presets` | 查询、新增/更新（含品牌 CI 校验）与删除望舒高频 Prompt 预设词 |
| `POST /api/webhooks/fal` | fal.ai 队列完成回调（HMAC 签名校验 + 幂等去重），关闭网页也能自动拉片入 R2 + 废片黑帧哨兵 QC + 写 D1 + 同步 Notion DB 4 + 写 `image_ready`/`video_ready` 过程流 |

### SKU、双轨创作、多引擎队列与全域资产
| 方法与路由 | 功能说明 |
| --- | --- |
| `POST /api/skus/upsert` / `POST /api/projects/upsert` | 新建或编辑 SKU 与双轨企划并反向同步 Notion |
| `POST /api/shots/upsert` / `reorder` / `delete` | 动态 N 镜/版位增删改与排序 |
| `POST /api/generate` / `/tweak` / `/video` / `/projects/batch-generate` | 统一可插拔多引擎提交（支持 `seed`、`end_image_url`、`source_video_url`、`safe_rewrite` 安全改写重绘、`shootout_providers` 双模型并发盲测、自动计算 `estimated_cost_usd` 并挂载 fal Webhook） |
| `POST /api/jobs/poll` | 手动/定时兜底轮询 Runway 与 fal 队列并执行 `finalizeCompletedJob`（含废片黑帧哨兵与树状接力） |
| `GET /api/assets/overview` / `POST /api/r2/reindex` / `claim` | Notion 6 大库全景与 R2 存储桶目录扫描、三态对账及孤儿资产一键认领 |
| `POST /api/notion/sync` / `POST /api/ci/run` | Notion 6 大数据源双向分页同步；在线文本或 Notion「PR待审」品牌红线 CI 巡检 |
| `GET/POST /api/export-fcpxml` | 返回含 `media_manifest`（供前端 JSZip 打包离线 ZIP）的配置 JSON 或直接下载 FCP v1.10 `.fcpxml`（主轨 `primary` + `<audition>` 试演集 + `lane=-1/-2` 音轨 + `lane=1` 俄语字幕 + `lane=2` 透明金标） |

---

## 4. 已接入的 14 大可插拔 AI 引擎矩阵（`server/providers/registry.js`）

| Provider ID | 能力分类 | 密钥 | 参考单价 | 核心能力说明 |
| --- | --- | --- | --- | --- |
| `fal:flux-kontext` | `image.edit` | `FAL_KEY` | \$0.04/张 | 单图连续性衍生微调，支持 Seed 与 Webhook |
| `fal:flux-kontext-multi` | `image.multi_ref` | `FAL_KEY` | \$0.08/张 | 模特 + SKU 白底/手持图多参考同框融合 |
| `fal:birefnet` | `image.utility` | `FAL_KEY` | \$0.01/张 | 商品白底高精抠透明底 PNG |
| `fal:clarity-upscaler` | `image.utility` | `FAL_KEY` | \$0.03/张 | 商业级 4K 纹理放大 |
| `runway:gen4.5` | `video.i2v` | `RUNWAYML_API_SECRET` | \$0.12/秒 | 旗舰电影级 I2V，传入 `endImageUrl` 自动切 `first`+`last` 首尾帧衔接 |
| `runway:gen4_turbo` | `video.i2v` | `RUNWAYML_API_SECRET` | \$0.05/秒 | 极速试拍，同样支持 `first`+`last` 首尾帧衔接 |
| `fal:kling-v3-pro` | `video.i2v` | `FAL_KEY` | \$0.14/秒 | 手部持管物理稳定度强项，支持首尾帧过渡 |
| `fal:veo3.1-fast` | `video.i2v` | `FAL_KEY` | \$0.10/秒 | 自然物理光影与发丝/散景动态 |
| **`fal:veo3.1-flf`** | `video.flf` | `FAL_KEY` | \$0.10/秒 | **v3.1 新增**：`fal-ai/veo3.1/fast/first-last-frame-to-video` 首尾帧丝滑衔接 |
| **`fal:flux3-extend`** | `video.extend` | `FAL_KEY` | \$0.12/秒 | **v3.1 新增**：`blackforestlabs/flux-3/extend-video` 尾帧向后无缝续写 |
| `runway:aleph2` | `video.v2v` | `RUNWAYML_API_SECRET` | \$0.15/秒 | 真品实拍换产品 / 换高定场景 |
| `elevenlabs:tts` | `audio.tts` | `ELEVENLABS_API_KEY` | \$0.05/次 | 俄语高定旁白 MP3 直存 R2 入 FCP 音轨 |
| `elevenlabs:sfx` | `audio.sfx` | `ELEVENLABS_API_KEY` | \$0.05/次 | 开盖磁吸 / 环境 Foley 拟音直入 FCP 音轨 |
| `wangshu:director` | `assist.prompt` | 内置常驻 | \$0 | SKU 物理锚点合规分镜与摄影 Prompt 编排器 |
