-- =============================================================================
-- 望舒 (WangShu) Creative OS v3.1 数据库升级迁移
-- 核心升级：
--   1. 新增 canvas_nodes 与 canvas_edges（交互式连续性与视频节点连线画布持久化）
--   2. 新增 prompt_presets（望舒高定高频 Prompt 预设词库）
--   3. 扩展 jobs 与 variants：支持 seed 复现、estimated_cost_usd 成本追踪、qc_status 黑帧/废片哨兵、take_role (primary | audition | candidate)
-- =============================================================================

-- 1. 视频节点画布：节点表
CREATE TABLE IF NOT EXISTS canvas_nodes (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  node_type TEXT NOT NULL,       -- model_ref | sku_ref | master_image | video_clip | audio_clip | fcp_output
  ref_id TEXT DEFAULT '',        -- 关联实体 ID（模特 code / sku_asset id / variant id / job id / 'fcp'）
  label TEXT NOT NULL,
  pos_x REAL DEFAULT 0,
  pos_y REAL DEFAULT 0,
  config_json TEXT DEFAULT '{}', -- 额外展示与生成参数（如缩略图、引擎、seed、duration、prompt）
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_canvas_nodes_project ON canvas_nodes(project_id, node_type);

-- 2. 视频节点画布：语义连线表
CREATE TABLE IF NOT EXISTS canvas_edges (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  source_node_id TEXT NOT NULL,
  target_node_id TEXT NOT NULL,
  edge_type TEXT NOT NULL,       -- anchor_derive | first_frame | last_frame | extend_from | product_ref | audio_track | sequence_next
  sort_order INTEGER DEFAULT 1,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_canvas_edges_project ON canvas_edges(project_id, edge_type, sort_order);

-- 3. 望舒高频 Prompt 预设词库
CREATE TABLE IF NOT EXISTS prompt_presets (
  id TEXT PRIMARY KEY,
  category TEXT NOT NULL,        -- 光影场景 | 镜头构图 | 锁脸护栏 | SKU规格 | 唇妆质感 | 电影运镜
  title TEXT NOT NULL,
  prompt_text TEXT NOT NULL,
  scope TEXT DEFAULT 'global',   -- image | video | global
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_prompt_presets_scope ON prompt_presets(scope, category);

-- 4. 扩展 jobs 表：可复现种子、单片预估成本、废片质检哨兵、FCP Take 角色
ALTER TABLE jobs ADD COLUMN seed INTEGER DEFAULT NULL;
ALTER TABLE jobs ADD COLUMN estimated_cost_usd REAL DEFAULT 0;
ALTER TABLE jobs ADD COLUMN qc_status TEXT DEFAULT 'ok';          -- ok | black_frame | warning
ALTER TABLE jobs ADD COLUMN take_role TEXT DEFAULT 'candidate';   -- primary | audition | candidate

-- 5. 扩展 variants 表：可复现种子、预估成本、废片质检哨兵、角色标识
ALTER TABLE variants ADD COLUMN seed INTEGER DEFAULT NULL;
ALTER TABLE variants ADD COLUMN estimated_cost_usd REAL DEFAULT 0;
ALTER TABLE variants ADD COLUMN qc_status TEXT DEFAULT 'ok';      -- ok | black_frame | warning
ALTER TABLE variants ADD COLUMN take_role TEXT DEFAULT 'candidate';

-- =============================================================================
-- 预置望舒高频 Prompt 预设词（严格遵循品牌红线与 Flux Kontext 安全过滤避坑规范）
-- =============================================================================

INSERT OR IGNORE INTO prompt_presets (id, category, title, prompt_text, scope, created_at) VALUES
(
  'preset_ws_light_3200k',
  '光影场景',
  '3200K 暖洞石剧院光影',
  'Intimate dimly lit luxury European theater powder vestibule with warm honed travertine stone walls, minimalist frameless mirror catching warm 3200K golden tungsten wall-sconce light, heavy dark walnut door with golden foyer light seam, deep velvety shadows, subtle 35mm film grain.',
  'global',
  '2026-12-15T13:00:00Z'
),
(
  'preset_ws_macro_100mm',
  '镜头构图',
  '100mm 鼻下唇部微距（安全防黑帧）',
  'Luxury cosmetics editorial 100mm macro close-up portrait framing cleanly from nose tip down to smooth gently rounded chin and matte-black velvet lapel, shallow cinematic depth of field, authentic skin texture and delicate natural lip pores.',
  'image',
  '2026-12-15T13:00:00Z'
),
(
  'preset_ws_eu03_chin',
  '锁脸护栏',
  'EU-03 圆润无沟下巴兜底词',
  'EU-03 Mila, sleek honey-brown straight hair, calm blue-grey eyes. Smooth, gently rounded natural chin with NO chin cleft and NO chin dimple. Authentic candid European arthouse cinema expression with zero stiff commercial smile.',
  'global',
  '2026-12-15T13:00:00Z'
),
(
  'preset_ws_lip001_spec',
  'SKU规格',
  'WS-LIP-001 细长方管物理规格',
  'WangShu WS-LIP-001 luxury lipstick: slender 3.93:1 warm ivory porcelain square outer case (#F4EBDE, 20.5x20.5x68.5mm) crowned with a 12mm mirror-gold dome knob finial (total 80.5mm), champagne-gold (#DEBA76) plum blossom, single-frame seal and WANGSHU serif wordmark; pull-out stepped mirror-gold cylindrical inner tube held at true 80.5mm finger scale.',
  'global',
  '2026-12-15T13:00:00Z'
),
(
  'preset_ws_satin_red',
  '唇妆质感',
  '经典缎光正红唇（涂后定场）',
  'Lips freshly coated in rich luminous classic satin true-red lipstick (#9E1B24) with refined warm tungsten specular sheen contrasting sharply against tailored matte-black velvet blazer.',
  'image',
  '2026-12-15T13:00:00Z'
),
(
  'preset_ws_bare_lips',
  '唇妆质感',
  '严格素唇原生对照（涂前）',
  'Completely natural bare soft-nude lips with zero red pigment, delicate authentic natural lip texture, calm relaxed resting mouth.',
  'image',
  '2026-12-15T13:00:00Z'
),
(
  'preset_ws_motion_mirror',
  '电影运镜',
  '50mm 镜前缓慢推近定场',
  'Subtle 50mm cinema push-in. She finishes pressing her luminous satin red lips together, lowers her hand smoothly out of frame, and lifts her calm poised gaze toward her mirror reflection as warm 3200K sconce light glints gently.',
  'video',
  '2026-12-15T13:00:00Z'
),
(
  'preset_ws_motion_door',
  '电影运镜',
  '35mm 推门步入金色散景（衔接转场）',
  'Smooth 35mm tracking cinema shot. She pushes open the dark walnut vestibule door and glides forward into warm defocused golden chandelier bokeh of the theater foyer, a subtle draft stirring loose hair strands.',
  'video',
  '2026-12-15T13:00:00Z'
);

-- =============================================================================
-- v3.1.1 追加：Live 实时导演监视器 & 人工介入优先权（Human Override）
-- =============================================================================

-- 6. 实时制作过程流日志表（记录 AI 导演与主理人/团队每一步节点连线、Prompt、Take 选择与人工接管）
CREATE TABLE IF NOT EXISTS activity_logs (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  actor TEXT NOT NULL,            -- chris | director | editor | ai-director
  action_type TEXT NOT NULL,      -- storyboard_publish | edge_connect | batch_submit | image_ready | video_submit | video_ready | take_selected | human_override | ai_paused
  target_type TEXT DEFAULT '',    -- project | shot | variant | job | node | edge | comment
  target_id TEXT DEFAULT '',
  summary TEXT NOT NULL,
  detail_json TEXT DEFAULT '{}',  -- 含完整 prompt、模型、seed、父子节点 ID、生成耗时与预估成本
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_activity_logs_project_time ON activity_logs(project_id, created_at DESC);

-- 7. projects 表增加 ai_paused（0 = 正常 AI 协同，1 = 主理人正在人工介入暂停 AI 自动推进）
ALTER TABLE projects ADD COLUMN ai_paused INTEGER DEFAULT 0;

-- 8. variants 与 jobs 表增加 manual_override（0 = 默认，1 = 人类手动锁定/改词/指定主 Take，禁止 AI 覆盖）
ALTER TABLE variants ADD COLUMN manual_override INTEGER DEFAULT 0;
ALTER TABLE jobs ADD COLUMN manual_override INTEGER DEFAULT 0;

