# 架构说明、API 契约与可扩展 AI 引擎接入指南（v3.2）

## 1. Cloudflare 全云端资源清单

| 资源类型 | 名称 / 绑定 | 说明 |
| --- | --- | --- |
| Cloudflare Pages | `wangshu-continuity-studio` | 生产域名 `https://wangshu-continuity-studio.pages.dev`（静态目录 `public/`） |
| Cloudflare Pages Functions | `functions/api/[[route]].js` + `server/*` | 纯 Web 标准 ES Modules，零 Node 专属依赖 |
| Cloudflare D1 | `wangshu-continuity-db` (binding: `DB`) | UUID `e77d9eb9-f810-434b-a375-9413469a03aa`（26 张表，`0001`–`0005`） |
| Cloudflare R2 | `beauty-content-hub` (binding: `ASSETS_BUCKET`) | 公开访问域 `https://pub-cb8085d07cfe416b8c57376aa354818b.r2.dev` |

---

## 2. D1 数据表结构（26 张表，兼容 v2.0 → v3.0 → v3.1 → v3.2 平滑迁移）

### A. SKU 数字孪生与标准参考底座
1. `skus`：SKU 主档案（`id`/`code` 如 `WS-LIP-001`、中俄双语名称、色号 `shades_json`、物理参数 `specs_json`、强制注入锚点 `prompt_anchor`、Notion 映射）
2. `sku_assets`：SKU 标准参考资产与全局透明品牌 VI（`packshot | handheld_ref | swatch | brand_vi | moodboard`）

### B. 双轨广告企划、视频节点画布、Live 导演监视器与安全加固（v3.2 加固）
3. `projects`：广告企划 / 视频脚本（含 `ai_paused`: `0 | 1` 人工接管暂停 AI、**`graph_revision`**：画布乐观锁版本号）
4. `shots`：动态 N 镜视频分镜或平面版位（`include_product`、`product_ref_url`、`ru_subtitle`、`edit_duration`、`locked_video_job_id`）
5. `variants`：母板/广告图版本树（含 `seed`、`estimated_cost_usd`、`qc_status`: `ok | black_frame | warning`、**`qc_detail_json`**、**`source_job_id`**、`take_role`、`manual_override`；唯一索引 `UNIQUE(shot_id, version)`）
6. `comments`：多人协同审片批注
7. `jobs`：统一多引擎异步任务队列（含 `seed`、`estimated_cost_usd`、`qc_status`、`take_role`: `primary | audition | candidate`、`manual_override`、**`created_by_actor`** (`human | ai`)、**`actual_duration_sec`**、**`has_audio`**）
8. `canvas_nodes`：视频节点连线画布持久化（v3.2 重建为复合主键 `PRIMARY KEY (project_id, id)`，支持多项目隔离与 `DB.batch()` 原子写入）
9. `canvas_edges`：节点语义连线持久化（v3.2 重建为复合主键 `PRIMARY KEY (project_id, id)`）
10. `prompt_presets`：望舒高定高频 Prompt 预设词库
11. `activity_logs`：Live 实时导演监视器过程流（v3.2 重建为自增单调主键 `seq INTEGER PRIMARY KEY AUTOINCREMENT` + 索引 `(project_id, seq ASC)`，彻底消除客户端时钟漂移漏消息）
12. **`auth_rate_limits`（v3.2 新增）**：D1 登录失败计数与 15 分钟锁定期（5 次失败返回 `429 Too Many Requests`）

### C. Notion 6 大库双向镜像 & 类 Notion R2 全域数字资产台（v3.2 扩展 `r2_objects` + 新增 7 表）
13. `signed_models`：签约数字模特多角度基准库（严格白名单 `EU-03` / `EU-01` / `AS-03`）
14. `notion_assets` / 15. `notion_references` / 16. `notion_worklogs` / 17. `notion_docs`：Notion 6 大库镜像
18. `ci_reports`：望舒品牌红线 CI 巡检记录
19. `r2_objects`（v3.2 扩展 16 字段）：R2 全桶全量分页索引 + 类 Notion 属性（`display_title`、`asset_kind`、`shot_code`、`version`、`model_code`、`review_status`、`qc_status`、`qc_detail_json`、`width`、`height`、`duration_sec`、`sha256`、`owner`、`is_missing`、`manual_override`、`updated_at`）
20. **`asset_tags`（v3.2 新增）**：预置望舒品牌标签库（色号/妆效/合规/黑帧/场景）
21. **`asset_tag_links`（v3.2 新增）**：资产与多选标签关联表
22. **`asset_relations`（v3.2 新增）**：资产上下游血缘关系表（`derived_from | first_frame_of | last_frame_of | extended_from | extracted_from`）
23. **`asset_collections`（v3.2 新增）**：智能集合（预置 8 个望舒高频智能视图 + 支持用户自定义保存）
24. **`asset_rules`（v3.2 新增）**：自动归类与路径解析规则（预置 5 条规则，支持 Dry-Run 演练预览）
25. **`asset_views`（v3.2 新增）**：Gallery / Table / Board 自定义保存视图
26. **`asset_audit_log`（v3.2 新增）**：批量编辑 / 认领 / 规则应用审计快照，支持一键 Undo 撤销

---

## 3. 后端 REST API 契约（`functions/api/[[route]].js`）

除 `GET /api/health`、`GET /api/r2/proxy`、`POST /api/webhooks/fal`（强制 `job_id + exp + HMAC sig` + fal CDN 白名单）与 `POST /api/auth/login`（PBKDF2/常量时间密码校验 + D1 429 速率限制）外，其余接口均需请求头 `Authorization: Bearer <token>`（内部专用用户名 + 密码鉴权，无 Cloudflare Access）。
- **零默认密钥硬性门禁**：服务端若缺失 `AUTH_HMAC_SECRET` 或 `STUDIO_USERS_JSON`，所有鉴权与 Webhook 路由立即返回 `503 Service Unavailable`。
- **凭据级 AI 身份不可降级**：AI 账号（`actorType: "ai"` 或 `AI_DIRECTOR_TOKEN`）始终强制判定为 AI，忽略客户端 `X-Actor` 伪造；无权调用 `POST /api/projects/:id/ai-pause`（`403`）；当 `ai_paused === 1` 时所有写操作返回 `409 Conflict`；严禁修改 `manual_override = 1` 的母板或主 Take（`403`）。

### 基础与鉴权
| 方法与路由 | 功能说明 |
| --- | --- |
| `GET /api/health` | 公开健康探针（返回 `version: "3.2.0"`、`hasD1`、`hasR2`、`authConfigured`） |
| `GET /api/r2/proxy?url=...` | 同源 R2 媒体 CORS 安全代理（仅望舒官方 R2 桶，强制 `X-Content-Type-Options: nosniff`，SVG/HTML 强制 `attachment` 下载防 XSS） |
| `POST /api/auth/login` / `GET /api/auth/me` | 用户名 + 密码登录签发 7 天 HMAC-SHA256 Token（支持 PBKDF2-SHA256 与 5 次失败 429 限流） |
| `GET /api/bootstrap?sku_id=...&project_id=...` | 拉取 SKU、企划、分镜、版本树、任务、模特、预设库、成本汇总、实时过程流与 `latestActivitySeq` |

### AI 导演 ↔ Studio 零粘贴双向同步、节点画布与 Live 实时监视器（v3.2 加固）
| 方法与路由 | 功能说明 |
| --- | --- |
| `POST /api/storyboards/publish` | AI 导演推送结构化分镜包（模型白名单校验 + `ai_paused` 守卫 + 品牌 CI + R2 归档 + D1 `ON CONFLICT` 幂等写 + Notion 同步） |
| `GET /api/projects/:id/review-summary` | 返回结构化审片摘要、批注、主 Take/试演集、累计费用、`ai_paused` 与 `human_overrides` 清单 |
| `GET /api/projects/:id/activity?since_seq=<int>` | Live 实时监视器单调序列号增量拉取（返回 `latest_seq`、`has_more`、`graph_revision`、`logs`、最新画布与任务） |
| `POST /api/projects/:id/ai-pause` | 仅限人类成员开关 `ai_paused`（AI 账号返回 `403`）；恢复时自动续跑挂起的 `WAITING_ANCHOR` 接力任务 |
| `GET /api/projects/:id/graph` | 读取项目画布与 `graph_revision`；首次自动合成带项目前缀 ID 的拓扑并原子落库 |
| `POST /api/projects/:id/graph` | 校验 `base_revision` 乐观锁（冲突返回 `409 GRAPH_CONFLICT` + 最新画布），`DB.batch()` 单事务原子替换节点与连线 |
| `POST /api/jobs/take-role` | 切换视频 Take 角色（AI 修改 `manual_override=1` 返回 `403`；`black_frame` 禁止设主 Take 返回 `400`） |
| `POST /api/variants/from-frame` | 视频任意帧无损 PNG 抽帧入 R2（真实像素 QC + 独立 `source_job_id` 血缘字段 + 自动挂入画布并递增 `graph_revision`） |
| `POST /api/webhooks/fal` | fal.ai 异步回调（强制 `job_id + exp + HMAC sig` + fal CDN 白名单 + `FINALIZING` 原子抢占 + 真实像素/容器时长 QC） |

### 类 Notion R2 全域数字资产台（v3.2 新增）
| 方法与路由 | 功能说明 |
| --- | --- |
| `GET /api/assets/query` | 多维 SQL 筛选（SKU/项目/资产类型/审核状态/QC/标签/淘汰模特拦截/目录前缀/搜索/排序）+ 真实 `COUNT(*)` 分页与统计 |
| `GET /api/assets/detail?key=...` | 获取资产全属性、标签、像素 QC 详情、上下游血缘（`upstream`/`downstream`）、关联 Notion/Variant/Job 与过程流 |
| `PATCH /api/assets/batch` | 批量更新 SKU、项目、资产类型、审核状态、备注、标签（含人工覆盖与可选 Notion 同步），写入可撤销 `audit_id` |
| `POST /api/assets/undo` | 根据 `audit_id` 一键恢复上次批量编辑/认领/规则应用的资产历史快照 |
| `POST /api/assets/claim-batch` | 批量认领孤儿 R2 资产归属至目标 SKU（去重防重复写入 `sku_assets` + 可选 Notion 同步 + 审计快照） |
| `POST /api/assets/rules/apply` | 自动归类规则引擎（`dry_run: true` 差异预览 / `dry_run: false` 批量执行 + 可撤销审计） |
| `POST /api/assets/backfill` | 全量同步 D1 血缘表 `asset_relations` 并对未质检媒体抽样补跑真实像素/MP4 容器 QC 与 SHA-256 |
| `GET/POST /api/assets/collections` & `/views` | 读写智能集合与自定义保存视图（Gallery / Table / Board） |

### SKU、双轨创作、多引擎队列与 FCP 离线工程
| 方法与路由 | 功能说明 |
| --- | --- |
| `POST /api/skus/upsert` / `/skus/assets` | 管理 SKU 与参考资产（上传触发 `black_frame` 默认 `400` 拦截） |
| `POST /api/projects/upsert` / `/shots/*` | 企划与分镜管理（`ON CONFLICT` 保留 `ai_paused`/`graph_revision`；严禁 AI 删除含人工锁定的分镜） |
| `POST /api/generate` / `/tweak` / `/video` / `/projects/batch-generate` | 多引擎提交（强制模特白名单、淘汰模特 URL 拦截、视频自动注入 EU-03 无下巴沟约束、FLF `supportsEndFrame` 强校验、`created_by_actor` 独立记录） |
| `POST /api/jobs/poll` | 手动/兜底轮询队列与原子收口 |
| `POST /api/r2/reindex` / `/notion/sync` / `/ci/run` | 全桶分页对账（无 1500 上限 + `head()` 缺失检测 + 清理过期行）、Notion 6 大库双向同步与严格字距品牌红线 CI |
| `GET/POST /api/export-fcpxml` | FCP v1.10 `.fcpxml`（自动剔除 `black_frame`、透传真实 `actual_duration_sec`/`has_audio`、严格遵循 DTD `<title>` 子节点顺序）与 `media_manifest` |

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

---

## 5. v4.6 团队全员 AI 接入网关（Streamable HTTP MCP + OpenAPI 3.1）与活体品牌知识库

### 5.1 协议端点与鉴权
- **Streamable HTTP MCP 端点**：`POST /api/mcp`（兼容根路径别名 `POST /mcp`），支持 JSON-RPC 2.0 单条/批处理与 MCP `2024-11-05` / `2025-03-26` / `2025-06-18` / `2025-11-25` / `2026-07-28` 协议握手；`GET / DELETE` 按无状态规范返回 `405 Method Not Allowed`。
- **OpenAPI 3.1 规范文档**：`GET /api/openapi.json`（供 ChatGPT Custom GPT Actions、Dify、Coze 直接 URL 导入）。
- **认证头**：`Authorization: Bearer ws_live_<48位随机十六进制>` 或 `X-API-Key: ws_live_<48位随机十六进制>`。服务端 `api_keys` 表仅保存 WebCrypto `SHA-256` 摘要，不落库明文。

### 5.2 四级角色预设与 8 大细粒度 Scopes
| 角色预设 | 默认日预算 | 默认包含 Scopes | 适用成员与能力边界 |
| --- | --- | --- | --- |
| `viewer` | `\$0.00` | `brand:read`, `assets:read`, `projects:read` | 只读查品牌宪章、SKU 规格、模特眼神母版、R2 物料与项目审片进度 |
| `contributor` | `\$0.00` | `viewer` + `knowledge:write`, `assets:write` | 可沉淀实战经验/配方、提议新核心标准、整理 R2 标签与写审片批注 |
| `producer` | `\$10.00` | `contributor` + `projects:write`, `generation:run` | 可发布三轨分镜包、调用生图/C 轨真品换物/多引擎视频（受日限额与主理人锁保护） |
| `admin` | `\$50.00` | 全部 8 项（含 `admin:manage`） | 主理人专属：签发/吊销团队密钥、审批核心品牌标准转正、版本回滚、维护 SKU 主档案 |

### 5.3 活体品牌知识库双层防污染治理（`brand_knowledge` & `brand_knowledge_revisions`）
- **核心受控层 (`governance_tier = 'core'`)**：`brand_redline`、`vi_standard`、`sku_physical_spec`、`model_policy`。非主理人 AI 提交新建或修订时自动进入待审状态（对已生效条目的修改暂存于 `pending_proposal_json`，绝不污染线上现行标准）；主理人通过 `POST /api/knowledge/review`（或 MCP `review_knowledge_proposal`）批准后立即转正并动态接入全站 CI（如 `extra_forbidden_words`）与品牌宪章。
- **实战共创层 (`governance_tier = 'operational'`)**：`product_selling_point`、`prompt_recipe`、`pitfall_lesson`、`market_copy_ru`、`shoot_sop`。具备 `knowledge:write` 的成员 AI 调用 `contribute_brand_knowledge` 后即时全员共享生效，每一次变更均写入 `brand_knowledge_revisions` 支持 `POST /api/knowledge/rollback` 一键回滚。

