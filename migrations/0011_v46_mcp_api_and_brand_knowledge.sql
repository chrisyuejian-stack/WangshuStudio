-- =============================================================================
-- 望舒 (WangShu) Creative OS v4.6 — 团队 AI (MCP / OpenAPI) 权限网关 & 活体品牌数字知识库迁移
-- 核心能力：
--   1. api_keys：四级角色预设 (viewer / contributor / producer / admin) + 细粒度 Scope + 单日美元额度风控（仅存 SHA-256 哈希，零明文）
--   2. api_access_logs：MCP Tools 与 REST API 调用审计流、成员 AI 归因与费用统计
--   3. brand_knowledge & brand_knowledge_revisions：双层治理（core 核心红线审批生效 / operational 实战经验即时共享）+ 不可变版本回滚
-- =============================================================================

-- 0. jobs 表关联调用方 API Key ID（用于精准核算单成员 AI 每日生成消耗）
ALTER TABLE jobs ADD COLUMN api_key_id TEXT DEFAULT '';
CREATE INDEX IF NOT EXISTS idx_jobs_api_key_time ON jobs(api_key_id, created_at DESC);

-- 1. 团队成员 AI 接入密钥表（仅存储 SHA-256 摘要，绝不落库明文）
CREATE TABLE IF NOT EXISTS api_keys (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  member_name TEXT NOT NULL,
  client_type TEXT DEFAULT 'mcp',         -- cursor | claude | chatgpt | dify | custom | mcp
  role_preset TEXT NOT NULL DEFAULT 'viewer', -- viewer | contributor | producer | admin
  scopes_json TEXT NOT NULL DEFAULT '["brand:read","assets:read","projects:read"]',
  key_prefix TEXT NOT NULL,               -- 例如 ws_live_8a2f...3c9e
  key_hash TEXT UNIQUE NOT NULL,          -- SHA-256 hex
  allowed_sku_ids_json TEXT DEFAULT '[]', -- 空数组表示允许访问全部 SKU
  daily_budget_usd REAL DEFAULT 0,        -- 0 禁止付费生成；>0 每日限额；-1 不限额（仅主理人）
  status TEXT NOT NULL DEFAULT 'active',  -- active | revoked
  expires_at TEXT DEFAULT '',
  last_used_at TEXT DEFAULT '',
  usage_count INTEGER DEFAULT 0,
  notes TEXT DEFAULT '',
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  revoked_at TEXT DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_api_keys_status ON api_keys(status, role_preset);
CREATE INDEX IF NOT EXISTS idx_api_keys_member ON api_keys(member_name, status);

-- 2. MCP / REST 团队 AI 访问与消耗审计日志表
CREATE TABLE IF NOT EXISTS api_access_logs (
  id TEXT PRIMARY KEY,
  key_id TEXT NOT NULL,
  member_name TEXT NOT NULL,
  channel TEXT NOT NULL,                  -- mcp | rest
  action_name TEXT NOT NULL,              -- 例如 tool:search_brand_knowledge 或 POST /api/generate
  target_sku_id TEXT DEFAULT '',
  target_project_id TEXT DEFAULT '',
  estimated_cost_usd REAL DEFAULT 0,
  status_code INTEGER DEFAULT 200,
  summary TEXT DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_api_access_logs_key_time ON api_access_logs(key_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_api_access_logs_time ON api_access_logs(created_at DESC);

-- 3. 活体品牌设计标准、产品知识与实战配方主表
CREATE TABLE IF NOT EXISTS brand_knowledge (
  id TEXT PRIMARY KEY,
  category TEXT NOT NULL,                 -- brand_redline | vi_standard | sku_physical_spec | model_policy | product_selling_point | prompt_recipe | pitfall_lesson | market_copy_ru | shoot_sop
  governance_tier TEXT NOT NULL DEFAULT 'operational', -- core（核心受控，非主理人提交需审批） | operational（实战共创，即时共享）
  sku_id TEXT NOT NULL DEFAULT 'GLOBAL',  -- GLOBAL 或具体 SKU ID（如 WS-LIP-001）
  title TEXT NOT NULL,
  summary TEXT DEFAULT '',
  content_md TEXT NOT NULL,
  structured_json TEXT DEFAULT '{}',      -- 机器可读扩展规则（如 extra_forbidden_words, prompt_injection, palette, reference_r2_urls）
  tags_json TEXT DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'active',  -- active | proposed | archived | rejected
  pending_proposal_json TEXT DEFAULT '',  -- 对已生效 core 标准发起修订时暂存待审提案，不影响线上现行标准
  version INTEGER NOT NULL DEFAULT 1,
  is_pinned INTEGER DEFAULT 0,
  created_by TEXT NOT NULL,
  updated_by TEXT NOT NULL DEFAULT 'system',
  approved_by TEXT DEFAULT '',
  review_note TEXT DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_brand_knowledge_cat_status ON brand_knowledge(category, status, sku_id);
CREATE INDEX IF NOT EXISTS idx_brand_knowledge_tier ON brand_knowledge(governance_tier, status, is_pinned DESC, updated_at DESC);

-- 4. 品牌知识库全量不可变版本历史表（支持任意版本溯源与一键回滚）
CREATE TABLE IF NOT EXISTS brand_knowledge_revisions (
  id TEXT PRIMARY KEY,
  knowledge_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  action TEXT NOT NULL,                   -- create | update | propose | approve | reject | rollback | archive
  title TEXT NOT NULL,
  summary TEXT DEFAULT '',
  content_md TEXT NOT NULL,
  structured_json TEXT DEFAULT '{}',
  tags_json TEXT DEFAULT '[]',
  status_after TEXT NOT NULL,
  editor TEXT NOT NULL,
  change_note TEXT DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_bk_revisions_kid ON brand_knowledge_revisions(knowledge_id, version DESC);

-- =============================================================================
-- 预置种子：望舒（WangShu）10 大核心品牌设计标准、SKU 物理档案与混合影棚实战经验
-- =============================================================================

INSERT OR IGNORE INTO brand_knowledge (
  id, category, governance_tier, sku_id, title, summary, content_md, structured_json, tags_json,
  status, pending_proposal_json, version, is_pinned, created_by, updated_by, approved_by, created_at, updated_at
) VALUES
(
  'bk_core_redlines_v1',
  'brand_redline',
  'core',
  'GLOBAL',
  '望舒品牌定位与 10 大绝对视觉/宣称禁区',
  '面向俄罗斯与中亚市场的高定现代东方彩妆红线，严禁古装影楼风与违规医疗宣称。',
  '### 品牌核心定位
- **品牌名**：WangShu（望舒）
- **美学方向**：中高档现代东方奢侈美学（克制、留白、建筑感暖洞石 / 暗胡桃木 / 哑光黑丝绒、3200K 电影钨丝暖光）。
- **核心市场**：俄罗斯及中亚地区全年龄段女性。

### 绝对禁词（CI 自动拦截）
1. **廉价/戏服化古风禁词**：`古装`、`汉服`、`发冠`、`花钿`、`影楼`、`红灯笼`
2. **劣质陈列与未定稿物料禁词**：`亚克力`（廉价透明亚克力底座）、`未定稿纸盒`
3. **违规功效宣称禁词**：`100%不掉色`、`治疗唇炎`

> **否定语境豁免**：当同一分句前 8–12 字内出现「不使用 / 严禁 / 拒绝 / 避免 / 非」等明确否定词时（例如“严禁古装影楼风”），CI 自动判定为合规声明。',
  '{"extra_forbidden_words":[],"market":"RU_CIS","aesthetic":"modern_oriental_luxury"}',
  '["品牌红线","CI合规","俄罗斯中亚"]',
  'active',
  '',
  1,
  1,
  'chris',
  'chris',
  'chris',
  '2026-12-20T00:00:00Z',
  '2026-12-20T00:00:00Z'
),
(
  'bk_core_vi_palette_v1',
  'vi_standard',
  'core',
  'GLOBAL',
  '望舒高定色彩体系与官方鎏金/朱红印章 VI 规范',
  '暖黑底、暖象牙瓷白、香槟亮金与经典正红四色标准，以及 6 套官方透明 PNG 印章字标用法。',
  '### 标准品牌色板（严禁偏粉或高饱和荧光色）
- **高定暗场主底色**：暖黑 `#151210` / 次级深棕黑 `#1A1613`
- **器物主色（暖象牙瓷白）**：`#F4EBDE`（温润白瓷亚光质感，严禁塑料死白）
- **工艺点睛色（香槟亮金）**：`#DEBA76`（镜面金属与丝印金标）
- **核心唇色与印泥红（经典缎光正红）**：`#9E1B24`

### 官方透明 VI 落款资产使用准则
- **视频片尾 / 横版 KV 主标**：优先使用 `01_wangshu_wordmark_gold`（WANGSHU 横版衬线鎏金主字标）。
- **管身同源竖版落款**：`02_wangshu_seal_gold_single`（「望舒」单框鎏金印章，与 `WS-LIP-001` 管身丝印完全一致）。
- **浅色/暖瓷留白海报点睛**：`04_wangshu_seal_red_single`（阳文细框朱红印）或 `06_wangshu_seal_red_inverse`（阴文印泥满底红印）。
- **铁律**：所有海报与片尾 Logo 必须叠加 R2 官方透明 PNG，严禁让生图模型自由拼写中文印章作为最终印刷交付。',
  '{"palette":{"warm_black":"#151210","surface_dark":"#1A1613","ivory_porcelain":"#F4EBDE","champagne_gold":"#DEBA76","classic_red":"#9E1B24"},"default_lut":"wangshu_3200k","default_vi_key":"01_wangshu_wordmark_gold"}',
  '["VI规范","品牌色板","透明金标","3200K"]',
  'active',
  '',
  1,
  1,
  'chris',
  'chris',
  'chris',
  '2026-12-20T00:00:00Z',
  '2026-12-20T00:00:00Z'
),
(
  'bk_core_sku_wslip001_v1',
  'sku_physical_spec',
  'core',
  'WS-LIP-001',
  '主力 SKU WS-LIP-001（望舒凝脂描金方管唇膏）物理尺寸与结构铁律',
  '20.5×20.5×68.5mm 暖象牙瓷白方管 + 12mm 亮金圆顶旋钮（总高 80.5mm，3.93:1 细长比），抽拉双管结构。',
  '### 物理几何参数（任何生图/微调/视频严禁变形）
- **产品全称**：望舒凝脂描金方管唇膏（俄语：`Помада WANGSHU в фарфоровом футляре с золотым куполом`）
- **外管壳体**：`20.5 × 20.5 × 68.5 mm` 暖象牙瓷白 `#F4EBDE` 直角微倒角方管
- **顶部冠饰**：`12 mm` 镜面亮金扁圆顶旋钮（非球形香水盖！）
- **闭合总高与比例**：总高 **`80.5 mm`**，**`3.93 : 1` 纤细修长比例**（严禁生成矮胖方墩或圆形管身）
- **开启内部结构**：**抽拉式**平滑阶梯镜面金圆柱内管（带定位小凸点），**非普通旋转拔盖结构**
- **正面丝印细节**：`#DEBA76` 香槟亮金折角窗框 + 单框「望舒」印章 + 双梅花斜枝 + 祥云 + `WANGSHU` 衬线字标
- **主力色号**：`#01 经典缎光正红`（`#9E1B24`，润泽缎光，显白不拔干）',
  '{"sku_id":"WS-LIP-001","dimensions_mm":{"width":20.5,"depth":20.5,"case_height":68.5,"finial_height":12,"total_height":80.5},"ratio":"3.93:1","prompt_injection":"WangShu WS-LIP-001 slender 3.93:1 warm ivory porcelain square outer case (#F4EBDE, 20.5x20.5x68.5mm) crowned with a 12mm mirror-gold dome knob finial (total height 80.5mm), champagne-gold (#DEBA76) plum blossom, single-frame 望舒 seal and WANGSHU serif wordmark; pull-out stepped mirror-gold cylindrical inner tube."}',
  '["WS-LIP-001","物理尺寸","3.93:1","抽拉方管"]',
  'active',
  '',
  1,
  1,
  'chris',
  'chris',
  'chris',
  '2026-12-20T00:00:00Z',
  '2026-12-20T00:00:00Z'
),
(
  'bk_core_models_policy_v1',
  'model_policy',
  'core',
  'GLOBAL',
  '签约数字模特白名单、EU-03 无沟锁脸护栏与电影级非直视眼神准则',
  '仅允许 EU-03 Mila、EU-01 Alina、AS-03 Yue；强制注入 EU-03 圆润无沟下巴约束，剧情镜默认采用非直视母版。',
  '### 签约数字模特白名单
1. **`EU-03 · Mila`（主力白种摩登高定女主）**：所有涉及 `EU-03` 的生图、换物与视频 Prompt **必须自动注入**：
   `Smooth, gently rounded natural chin with NO chin cleft and NO chin dimple.`
2. **`EU-01 · Alina`（东欧清冷知性大女主）**
3. **`AS-03 · Yue 月`（东方清冷骨相高定）**

### 永久淘汰禁令
- **严禁使用或引用**：`EU-02`、`AS-01`、`AS-02`（包含任何带该编号的 R2 历史链接）。

### 眼神分流准则（v4.5 电影感核心）
- **剧情叙事镜头（默认 `off_camera` 非直视）**：必须选用 `08_gaze_down`、`09_gaze_mirror_side`、`10_profile_candid`、`11_eyes_closed`、`05_profile` 等非直视角度母版，杜绝模特全程直勾勾盯镜头像电商证件照。
- **片尾定场 / 平面主 KV（`direct` 直视）**：仅在明确需要眼神击穿银幕的单个定场镜使用 `01_front` / `02_3quarter` 直视母版。',
  '{"active_models":["EU-03","EU-01","AS-03"],"eliminated_models":["EU-02","AS-01","AS-02"],"eu03_chin_guard":"Smooth, gently rounded natural chin with NO chin cleft and NO chin dimple.","default_gaze_mode":"off_camera"}',
  '["签约模特","EU-03","锁脸护栏","非直视眼神"]',
  'active',
  '',
  1,
  1,
  'chris',
  'chris',
  'chris',
  '2026-12-20T00:00:00Z',
  '2026-12-20T00:00:00Z'
),
(
  'bk_op_hybrid_3track_sop',
  'shoot_sop',
  'operational',
  'GLOBAL',
  'v4.5 三轨混合电影流水线选轨决策指南（A 轨 / B 轨 / C 轨）',
  '彻底告别全 AI 硬扛定制包材：纯剧情走 A 轨、产品特写走 B 轨真品实拍 + Aleph 2.0、人物持品近景走 C 轨两步换物。',
  '### 三轨互斥选轨标准
1. **A 轨 `ai_story`（纯 AI 剧情轨）**
   - **适用镜头**：远景氛围、人物情绪特写、推门步入散景、无产品近距离交互镜头。
   - **做法**：选 `off_camera` 非直视模特母版 → 生成首帧（+ 可选尾帧 FLF）→ 送入 Runway Gen-4.5 / Kling O3 Pro / Seedance 2.5。
2. **B 轨 `live_relight`（真品实拍 + AI 换景重打光轨）**
   - **适用镜头**：**桌面产品特写、手指拾起口红、双手抽拉双管露膏体**（产品占画面主视觉或有精细机械抽拉动作）。
   - **手机实拍 4 条极简 SOP**：① 浅色哑光纯净桌面；② 9:16 竖屏固定机位 4K 30fps；③ 侧向暖光与目标场景光向一致；④ 手部动作放慢 1.5 倍拍 4–5 秒 → 扫码直传 Studio → 用 `Runway Aleph 2.0` 锁死前景真品并替换为 `SCN-01` 3200K 暖洞石场景。
3. **C 轨 `hybrid_inpaint`（AI 先拍戏 + 真品参考换物轨）**
   - **适用镜头**：**人物半身/近景手持口红对镜审视或轻触唇部**（需要签约模特脸部表演 + 手里拿着正确比例的望舒口红）。
   - **两步铁律**：第 ① 步**严禁喂白底棚拍大图**（防止 AI 把口红放大成保温杯并强行摆正），先自然生成人物松弛手势；第 ② 步打开换物弹窗，选「生活比例」真品参考图，用 `GPT Image 2.6 Edit` 或 `FLUX.2 Pro Edit` 精准替换为真品 `WS-LIP-001`。',
  '{"tracks":["ai_story","live_relight","hybrid_inpaint"]}',
  '["三轨工作流","实拍融合","Aleph2.0","SOP"]',
  'active',
  '',
  1,
  1,
  'chris',
  'chris',
  '',
  '2026-12-20T00:00:00Z',
  '2026-12-20T00:00:00Z'
),
(
  'bk_op_pitfall_inpaint_swap',
  'pitfall_lesson',
  'operational',
  'WS-LIP-001',
  '避坑复盘：C 轨真品换物与缩比倒影严禁使用纯文字 Fill，必选多图参考 Edit 引擎',
  'Flux Pro Fill 不接收 SKU 参考图会导致顶盖变成球形香水盖、印章乱码；须用 GPT Image 2.6 Edit 或 FLUX.2 Pro Edit。',
  '### 实战翻车原因（S02 案例复盘）
- `fal:flux-pro-fill` 仅支持 `image_url + mask_url + text`，**完全看不到右侧选中的真实 SKU 参考图**，会把原本正确的扁圆顶旋钮脑补成圆球香水盖，且无法处理桌面镜面倒影同步缩小。

### 正确引擎选型
1. **人物手持近景精准换包材 + 保留印刷字标**：首选 **`fal:gpt-image-2.6-edit`（GPT Image 2.6 Edit）**，同时读取 `[底图, 真品 SKU 图]` + 可选涂抹蒙版，原生支持中文指令并能精确写出单框「望舒」与 `WANGSHU`。
2. **桌面静物整体缩小 20%–30% + 自动重算倒影/接触阴影**：首选 **`fal:flux-2-pro-edit`（FLUX.2 Pro Edit）**（无需涂抹硬蒙版），或在使用蒙版时**务必将产品本体连同桌面阴影/倒影一并宽涂**留出收缩余量。',
  '{"recommended_engines":["fal:gpt-image-2.6-edit","fal:flux-2-pro-edit"],"avoid_for_sku_logo":["fal:flux-pro-fill"]}',
  '["避坑经验","C轨换物","GPT-Image-2.6","FLUX.2"]',
  'active',
  '',
  1,
  0,
  'chris',
  'chris',
  '',
  '2026-12-20T00:00:00Z',
  '2026-12-20T00:00:00Z'
),
(
  'bk_op_pitfall_flux_macro_safety',
  'pitfall_lesson',
  'operational',
  'GLOBAL',
  '避坑复盘：100mm 唇部微距镜头防 Flux 安全过滤黑图措辞规范',
  '避免 extreme intimate / sensual lips parted 等易触发上游误杀黑帧的词，改用高定美妆杂志微距摄影术语。',
  '### 触发黑帧高危词
在 100mm 鼻下唇部特写或涂抹微距镜头中，使用 `extreme intimate`、`sensual lips parted`、`seductive`、`bare skin` 极易触发 BFL / fal 上游安全过滤器返回纯黑 PNG（会被 Studio 质检哨兵标为 `black_frame`）。

### 标准高定替代措辞
- 统一改用：**`Luxury cosmetics editorial 100mm macro close-up portrait, calm relaxed lips, refined satin cosmetic finish, warm 3200K travertine lighting, 35mm cinema grain`**。
- 如遇疑似安全过滤黑帧，可直接调用 `check_brand_compliance` 开启 `safe_rewrite=true` 自动洗词。',
  '{"avoid_terms":["extreme intimate","sensual lips parted","seductive","boudoir"],"safe_replacement":"Luxury cosmetics editorial 100mm macro close-up portrait, calm relaxed lips, refined satin cosmetic finish"}',
  '["避坑经验","安全过滤","100mm微距","黑帧防护"]',
  'active',
  '',
  1,
  0,
  'chris',
  'chris',
  '',
  '2026-12-20T00:00:00Z',
  '2026-12-20T00:00:00Z'
),
(
  'bk_op_market_ru_copy_v1',
  'market_copy_ru',
  'operational',
  'WS-LIP-001',
  '俄罗斯与中亚市场（RU/CIS）高定视频字幕与广告文案调性规范',
  '采用克制诗意的电影独白式俄语文案，推荐 Georgia 衬线体，严禁促销叫卖腔与绝对化持久宣称。',
  '### 俄语文案美学准则
- **语感对标**：欧洲艺术电影独白与高定香氛/美妆大片（简短、克制、重情绪留白，每条字幕控制在 4–8 个俄语词以内）。
- **字体排版**：FCPXML 与海报字幕优先使用 **`Georgia` 衬线体**（暖象牙白 `#F4EBDE` 字色，微妙暗场投影，字距舒展）。
- **经典示例（《门开之前 / За секунду до выхода》）**：
  - 开场留白：`За секунду до выхода.`（登场前一秒。）
  - 器物触感：`Тишина тёплого фарфора.`（温润白瓷的静谧。）
  - 正红点睛：`Один штрих — и свет ваш.`（一抹落定，光影皆归你。）
- **合规提醒**：俄语及哈萨克斯坦广告投放同样严禁承诺「24 小时不掉色（100% стойкость без следов）」或任何药用修复唇炎表述。',
  '{"subtitle_font":"Georgia","subtitle_color":"#F4EBDE","max_words_per_line":8,"sample_lines_ru":["За секунду до выхода.","Тишина тёплого фарфора.","Один штрих — и свет ваш."]}',
  '["俄语文案","中亚市场","字幕排版","WS-LIP-001"]',
  'active',
  '',
  1,
  0,
  'chris',
  'chris',
  '',
  '2026-12-20T00:00:00Z',
  '2026-12-20T00:00:00Z'
),
(
  'bk_op_prompt_3200k_cinema',
  'prompt_recipe',
  'operational',
  'GLOBAL',
  '望舒标志性 3200K 暖洞石剧院前厅光影与 35mm 胶片质感基准配方',
  '跨平面 KV 与多镜视频保持统一影调的黄金环境光与摄影机参数锚点。',
  '### 黄金场景与光影锚点（可直接拼入生图/生视频 Prompt）
```text
Architectural honed warm beige travertine vestibule with dark walnut timber door seam spilling warm 3200K golden tungsten rim light, soft chiaroscuro sculptural shadows, subtle 35mm Kodak Vision3 500T film grain, high-fashion modern Oriental luxury editorial aesthetic, zero traditional costume props.
```
### 负面禁词锚点（Negative Prompt 推荐默认注入）
```text
duck face, exaggerated pouting, staring directly into camera lens, extra fingers, deformed lipstick tube, round perfume cap, telescoping cylinder, cheap acrylic stand, red lanterns, hanfu, oversaturated neon lighting, plastic skin
```',
  '{"lighting_kelvin":3200,"film_stock":"35mm Kodak Vision3 500T","default_negative_prompt":"duck face, exaggerated pouting, extra fingers, deformed lipstick tube, round perfume cap, cheap acrylic stand, red lanterns, hanfu"}',
  '["Prompt配方","3200K光影","暖洞石","NegativePrompt"]',
  'active',
  '',
  1,
  0,
  'chris',
  'chris',
  '',
  '2026-12-20T00:00:00Z',
  '2026-12-20T00:00:00Z'
),
(
  'bk_op_selling_wslip001_v1',
  'product_selling_point',
  'operational',
  'WS-LIP-001',
  'WS-LIP-001 核心消费者买点拆解（器物收藏感 × 经典缎光显白）',
  '供策划、电商详情页、达人种草 Brief 与 AI 脚本生成直接引用的三大核心买点。',
  '### 三大核心产品买点
1. **东方白瓷建筑器物感**：区别于市面上千篇一律的电镀塑料管，采用 `#F4EBDE` 暖象牙瓷白修长方管配 `12mm` 镜面亮金圆顶与梅花单框金印，拿在手中如当代东方艺术藏品，契合俄罗斯与中亚女性对精致礼赠与晚宴补妆仪式感的偏好。
2. **抽拉式双管阻尼仪式**：独特的抽拉式阶梯镜面金内管设计（带定位凸点），开合顺滑沉稳，极具镜头特写表现力（推荐 B 轨真品实拍展现抽拉微距与轻柔金属咔嗒拟音）。
3. **#01 经典缎光正红（Satin True-Red）**：专为冷白皮与暖橄榄皮双肤色调校的高显色缎光质地，一抹提亮气场且润泽不显唇纹（注意：仅描述丝缎光泽与舒适肤感，不做医疗级护唇宣称）。',
  '{"sku_id":"WS-LIP-001","hero_shade":"#01 经典缎光正红","gift_positioning":true}',
  '["产品卖点","WS-LIP-001","种草Brief","电商策划"]',
  'active',
  '',
  1,
  0,
  'chris',
  'chris',
  '',
  '2026-12-20T00:00:00Z',
  '2026-12-20T00:00:00Z'
);

INSERT OR IGNORE INTO brand_knowledge_revisions (
  id, knowledge_id, version, action, title, summary, content_md, structured_json, tags_json, status_after, editor, change_note, created_at
)
SELECT
  'bkr_init_' || id,
  id,
  1,
  'create',
  title,
  summary,
  content_md,
  structured_json,
  tags_json,
  status,
  created_by,
  'v4.6 品牌数字知识库初始化基线',
  created_at
FROM brand_knowledge;
