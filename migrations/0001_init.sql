-- 望舒 (WangShu) 连续性审片微调与视频化协同台 (Cloudflare D1 Schema)
CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL,
  title TEXT NOT NULL,
  model_id TEXT NOT NULL,
  model_name TEXT NOT NULL,
  model_ref_url TEXT NOT NULL,
  notion_page_id TEXT DEFAULT '',
  status TEXT DEFAULT 'AI执行中',
  sheet_r2_url TEXT DEFAULT '',
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS shots (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  code TEXT NOT NULL,
  sort_order INTEGER NOT NULL,
  title TEXT NOT NULL,
  lip_state TEXT NOT NULL,
  default_motion_prompt TEXT DEFAULT '',
  edit_duration REAL DEFAULT 3.5
);

CREATE TABLE IF NOT EXISTS variants (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  shot_id TEXT NOT NULL,
  shot_code TEXT NOT NULL,
  version INTEGER NOT NULL,
  parent_variant_id TEXT DEFAULT '',
  r2_url TEXT NOT NULL,
  prompt TEXT NOT NULL,
  tweak_note TEXT DEFAULT '',
  engine TEXT DEFAULT 'fal-ai/flux-pro/kontext',
  status TEXT DEFAULT 'candidate', -- candidate | needs_tweak | locked | rejected
  created_by TEXT DEFAULT 'system',
  locked_by TEXT DEFAULT '',
  notion_asset_id TEXT DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS comments (
  id TEXT PRIMARY KEY,
  variant_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  author TEXT NOT NULL,
  role TEXT DEFAULT '',
  body TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS jobs (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  shot_id TEXT NOT NULL,
  shot_code TEXT NOT NULL,
  source_variant_id TEXT NOT NULL,
  job_type TEXT NOT NULL, -- image_tweak | runway_i2v | runway_aleph2
  engine TEXT NOT NULL,   -- fal-ai/flux-pro/kontext | gen4.5 | gen4_turbo | aleph2
  external_id TEXT DEFAULT '',
  status_url TEXT DEFAULT '',
  response_url TEXT DEFAULT '',
  prompt TEXT NOT NULL,
  params_json TEXT DEFAULT '{}',
  status TEXT NOT NULL,   -- QUEUED | RUNNING | SUCCEEDED | FAILED
  output_r2_url TEXT DEFAULT '',
  result_variant_id TEXT DEFAULT '',
  error_msg TEXT DEFAULT '',
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_variants_project ON variants(project_id, shot_id, version);
CREATE INDEX IF NOT EXISTS idx_comments_variant ON comments(variant_id, created_at);
CREATE INDEX IF NOT EXISTS idx_jobs_project ON jobs(project_id, created_at DESC);

-- 预置 B02-B2_v3 真实项目与已生成 R2 连续性母板
INSERT OR IGNORE INTO projects (id, code, title, model_id, model_name, model_ref_url, notion_page_id, status, sheet_r2_url, updated_at)
VALUES (
  'B02-B2_v3',
  'B02-B2_v3',
  '单时空微电影《门开之前 / За секунду до выхода》',
  'EU-03',
  'EU-03 · Mila · 白种摩登年轻时尚',
  'https://pub-cb8085d07cfe416b8c57376aa354818b.r2.dev/models/signed/EU-03/20261214_220556_EU-03_02_3quarter_left.png',
  '4375ccb8-2511-8180-b120-d0a52c1dfeab',
  'AI执行中',
  'https://pub-cb8085d07cfe416b8c57376aa354818b.r2.dev/drafts/continuity_masters/B02-B2_v3/20261215_083043_B02-B2_v3_continuity_master_2x2.jpg',
  '2026-12-15T08:30:43Z'
);

INSERT OR IGNORE INTO shots (id, project_id, code, sort_order, title, lip_state, default_motion_prompt, edit_duration) VALUES
('B02-B2_v3_M-A', 'B02-B2_v3', 'M-A', 1, '母板 A (镜1锚点) · 35mm 洞石前厅起势 · 哑光黑丝绒 + 严格素唇深呼吸', '素唇（涂前）', 'Subtle handheld 35mm cinema breathing motion. She takes a slow, quiet deep breath in the warm dim travertine vestibule, her shoulders gently settling as soft golden light glints across the mirror edge.', 3.2),
('B02-B2_v3_M-B', 'B02-B2_v3', 'M-B', 2, '母板 B (镜3A锚点) · 100mm 鼻下极微距 · 严格素唇微张（待压唇上色基准）', '素唇（涂前）', 'Locked 100mm macro cinema frame. Her natural uncolored lips part by two millimeters in a calm, steady breath under warm golden side-key tungsten lighting.', 2.4),
('B02-B2_v3_M-C', 'B02-B2_v3', 'M-C', 3, '母板 C (镜3B锚点) · 50mm 镜前特写 · 经典缎光正红唇刚抿匀 + 眼神定场', '经典缎光正红（涂后）', 'Intimate 50mm close-up. She finishes pressing her luminous satin red lips together, lowers her ring finger smoothly out of frame, and lifts her calm blue-grey eyes toward her reflection with quiet poise.', 3.4),
('B02-B2_v3_M-D', 'B02-B2_v3', 'M-D', 4, '母板 D (镜4锚点) · 35mm 推门而出 · 同款黑丝绒 + 正红唇步入金色大厅散景', '经典缎光正红（涂后）', 'Smooth 35mm tracking shot. She pushes open the dark walnut door and steps gracefully forward into the warm golden chandelier bokeh of the theater foyer, a soft draft stirring her honey-brown hair.', 4.0);

INSERT OR IGNORE INTO variants (id, project_id, shot_id, shot_code, version, parent_variant_id, r2_url, prompt, tweak_note, engine, status, created_by, locked_by, created_at) VALUES
('var_b02_ma_v1', 'B02-B2_v3', 'B02-B2_v3_M-A', 'M-A', 1, '', 'https://pub-cb8085d07cfe416b8c57376aa354818b.r2.dev/drafts/continuity_masters/B02-B2_v3/20261215_082627_B02-B2_v3_MA_vestibule_bare_lips.png', '9:16 vertical European cinema medium-close film still inside an intimate, dimly lit luxury theater powder vestibule with warm honed travertine stone walls, EU-03 Mila wearing tailored MATTE-BLACK VELVET blazer dress, natural BARE SOFT-NUDE LIPS, smooth gently rounded chin with NO chin cleft.', 'Step 2 初始树状基准母板 M-A', 'fal-ai/flux-pro/kontext', 'locked', 'ai-pipeline', 'chris', '2026-12-15T08:26:27Z'),
('var_b02_mb_v2', 'B02-B2_v3', 'B02-B2_v3_M-B', 'M-B', 2, 'var_b02_ma_v1', 'https://pub-cb8085d07cfe416b8c57376aa354818b.r2.dev/drafts/continuity_masters/B02-B2_v3/20261215_083037_B02-B2_v3_MB_100mm_macro_bare_lips.png', 'Luxury cosmetics editorial 100mm macro close-up portrait of the EXACT woman from the reference image, keeping warm 3200K travertine vestibule lighting and tailored matte-black velvet V-neck collar, natural uncolored lips, smooth rounded chin with no cleft.', 'M-B 修复安全过滤重绘版（可继续微调裁切鼻下极微距）', 'fal-ai/flux-pro/kontext', 'needs_tweak', 'ai-pipeline', '', '2026-12-15T08:30:37Z'),
('var_b02_mc_v1', 'B02-B2_v3', 'B02-B2_v3_M-C', 'M-C', 1, 'var_b02_ma_v1', 'https://pub-cb8085d07cfe416b8c57376aa354818b.r2.dev/drafts/continuity_masters/B02-B2_v3/20261215_082644_B02-B2_v3_MC_50mm_mirror_red_lips.png', '50mm intimate cinema close-up of EU-03 Mila wearing the exact matte-black velvet V-neck blazer dress inside the warm 3200K travertine vestibule, lips freshly coated in classic satin true-red lipstick, ring fingertip near lower lip corner.', 'Step 2 镜前正红唇定场母板', 'fal-ai/flux-pro/kontext', 'candidate', 'ai-pipeline', '', '2026-12-15T08:26:44Z'),
('var_b02_md_v1', 'B02-B2_v3', 'B02-B2_v3_M-D', 'M-D', 1, 'var_b02_ma_v1', 'https://pub-cb8085d07cfe416b8c57376aa354818b.r2.dev/drafts/continuity_masters/B02-B2_v3/20261215_082644_B02-B2_v3_MD_35mm_door_exit_red_lips.png', '35mm handheld-style European cinema medium tracking shot of EU-03 Mila in matte-black velvet blazer dress and classic satin true-red lipstick pushing open the heavy dark walnut vestibule door into warm golden chandelier bokeh.', 'Step 2 推门步入金色散景母板', 'fal-ai/flux-pro/kontext', 'locked', 'ai-pipeline', 'chris', '2026-12-15T08:26:44Z');
