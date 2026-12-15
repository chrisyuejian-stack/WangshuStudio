-- =============================================================================
-- 望舒 (WangShu) Creative OS v3.0 数据库升级迁移
-- 核心升级：
--   1. 新增 skus 与 sku_assets（以 SKU 为核心的物理规格锚点、白底母版、手持尺度参考、透明品牌 VI）
--   2. 扩展 projects / shots / variants（支持平面广告 image + 视频广告 video 双轨企划、动态 N 镜、多图参考溯源、锁定视频 Take）
--   3. 新增 notion_assets / notion_references / notion_worklogs / notion_docs / r2_objects（Notion 6 大库 + R2 全桶对账统一呈现）
-- =============================================================================

-- 1. SKU 数字孪生主表
CREATE TABLE IF NOT EXISTS skus (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL,
  name_zh TEXT NOT NULL,
  name_ru TEXT DEFAULT '',
  category TEXT DEFAULT '唇部彩妆',
  hero_shade TEXT DEFAULT '',
  shades_json TEXT DEFAULT '[]',
  specs_json TEXT DEFAULT '{}',
  prompt_anchor TEXT DEFAULT '',
  selling_points TEXT DEFAULT '',
  cover_r2_url TEXT DEFAULT '',
  notion_page_id TEXT DEFAULT '',
  notion_url TEXT DEFAULT '',
  status TEXT DEFAULT '在售主力',
  updated_at TEXT NOT NULL
);

-- 2. SKU 标准参考资产与品牌全局透明 VI 资产表
CREATE TABLE IF NOT EXISTS sku_assets (
  id TEXT PRIMARY KEY,
  sku_id TEXT NOT NULL,           -- 具体 SKU ID（如 WS-LIP-001）或 GLOBAL_VI（品牌通用 VI）
  asset_role TEXT NOT NULL,       -- packshot | handheld_ref | swatch | brand_vi | moodboard
  sub_key TEXT DEFAULT '',
  title TEXT NOT NULL,
  usage_note TEXT DEFAULT '',
  r2_url TEXT NOT NULL,
  orig_r2_url TEXT DEFAULT '',
  sort_order INTEGER DEFAULT 1,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_sku_assets_sku ON sku_assets(sku_id, asset_role, sort_order);

-- 3. 扩展 projects 表（兼容升级为 SKU 下的双轨广告企划 Campaign）
ALTER TABLE projects ADD COLUMN sku_id TEXT DEFAULT 'WS-LIP-001';
ALTER TABLE projects ADD COLUMN campaign_type TEXT DEFAULT 'video'; -- video | image
ALTER TABLE projects ADD COLUMN aspect_ratio TEXT DEFAULT '9:16';
ALTER TABLE projects ADD COLUMN script_body TEXT DEFAULT '';
ALTER TABLE projects ADD COLUMN subtitles_json TEXT DEFAULT '[]';
ALTER TABLE projects ADD COLUMN vi_overlay_key TEXT DEFAULT '01_wangshu_wordmark_gold';
ALTER TABLE projects ADD COLUMN brief_json TEXT DEFAULT '{}';

-- 4. 扩展 shots 表（兼容视频分镜与平面广告版位 Slot）
ALTER TABLE shots ADD COLUMN include_product INTEGER DEFAULT 0;
ALTER TABLE shots ADD COLUMN product_ref_url TEXT DEFAULT '';
ALTER TABLE shots ADD COLUMN model_angle TEXT DEFAULT '02_3quarter_left';
ALTER TABLE shots ADD COLUMN aspect_ratio TEXT DEFAULT '9:16';
ALTER TABLE shots ADD COLUMN ru_subtitle TEXT DEFAULT '';
ALTER TABLE shots ADD COLUMN locked_video_job_id TEXT DEFAULT '';

-- 5. 扩展 variants 表（记录所属 SKU、媒体细分类型、画幅与多参考图溯源）
ALTER TABLE variants ADD COLUMN sku_id TEXT DEFAULT 'WS-LIP-001';
ALTER TABLE variants ADD COLUMN media_type TEXT DEFAULT 'image'; -- image | transparent_png | composited_ad
ALTER TABLE variants ADD COLUMN aspect_ratio TEXT DEFAULT '9:16';
ALTER TABLE variants ADD COLUMN ref_urls_json TEXT DEFAULT '[]';

-- 6. Notion AI 素材库（DB 4）全量双向镜像表
CREATE TABLE IF NOT EXISTS notion_assets (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  asset_type TEXT DEFAULT '视频首帧',
  review_status TEXT DEFAULT '待筛选',
  r2_url TEXT DEFAULT '',
  model_name TEXT DEFAULT '',
  prompt TEXT DEFAULT '',
  sku_id TEXT DEFAULT '',
  project_id TEXT DEFAULT '',
  notion_url TEXT DEFAULT '',
  updated_at TEXT NOT NULL
);

-- 7. Notion 参考 / 灵感库镜像表
CREATE TABLE IF NOT EXISTS notion_references (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  category TEXT DEFAULT '视觉参考',
  tags_json TEXT DEFAULT '[]',
  media_url TEXT DEFAULT '',
  source_url TEXT DEFAULT '',
  notes TEXT DEFAULT '',
  sku_id TEXT DEFAULT '',
  notion_url TEXT DEFAULT '',
  updated_at TEXT NOT NULL
);

-- 8. Notion 工作日志库与平台协同审计表
CREATE TABLE IF NOT EXISTS notion_worklogs (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  category TEXT DEFAULT '生产日志',
  summary TEXT DEFAULT '',
  author TEXT DEFAULT 'system',
  notion_url TEXT DEFAULT '',
  created_at TEXT NOT NULL
);

-- 9. Notion 顶层核心规范文档缓存表（Master / Roles / SOP）
CREATE TABLE IF NOT EXISTS notion_docs (
  id TEXT PRIMARY KEY,
  doc_key TEXT NOT NULL,
  title TEXT NOT NULL,
  content_text TEXT DEFAULT '',
  notion_url TEXT DEFAULT '',
  updated_at TEXT NOT NULL
);

-- 10. Cloudflare R2 全桶资产索引与三态对账表
CREATE TABLE IF NOT EXISTS r2_objects (
  r2_key TEXT PRIMARY KEY,
  r2_url TEXT NOT NULL,
  category TEXT DEFAULT 'other',       -- sku | models | brand_vi | continuity_masters | ad_images | videos | audio | other
  media_type TEXT DEFAULT 'image',     -- image | video | audio | other
  size_bytes INTEGER DEFAULT 0,
  etag TEXT DEFAULT '',
  sku_id TEXT DEFAULT '',
  project_id TEXT DEFAULT '',
  notion_page_id TEXT DEFAULT '',
  link_status TEXT DEFAULT 'orphan',   -- linked | cataloged | orphan
  notes TEXT DEFAULT '',
  uploaded_at TEXT DEFAULT '',
  indexed_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_r2_objects_cat ON r2_objects(category, media_type, link_status);
CREATE INDEX IF NOT EXISTS idx_projects_sku ON projects(sku_id, campaign_type, updated_at DESC);

-- =============================================================================
-- 预置种子数据：主力 SKU WS-LIP-001 完整物理规格、R2 母版白底图、6 视角手持参考、6 套透明 VI
-- =============================================================================

INSERT OR REPLACE INTO skus (
  id, code, name_zh, name_ru, category, hero_shade, shades_json, specs_json,
  prompt_anchor, selling_points, cover_r2_url, notion_page_id, status, updated_at
) VALUES (
  'WS-LIP-001',
  'WS-LIP-001',
  '望舒凝脂描金方管唇膏',
  'Помада WANGSHU в фарфоровом футляре с золотым куполом',
  '唇部彩妆',
  '#01 经典缎光正红',
  '[{"code":"#01","name":"经典缎光正红（涂后）","hex":"#9E1B24","prompt":"rich luminous CLASSIC SATIN TRUE-RED lipstick with subtle warm specular sheen"},{"code":"BARE","name":"素唇（涂前原生对照）","hex":"#CFA098","prompt":"completely natural BARE SOFT-NUDE LIPS with zero red lipstick pigment"}]',
  '{"shell_material":"暖象牙瓷白 #F4EBDE 方形管身","shell_size_mm":"20.5 × 20.5 × 68.5 mm","top_finial_mm":"12 mm 镜面亮金圆顶旋钮","total_height_mm":"80.5 mm","slender_ratio":"3.93 : 1 细长比例","inner_structure":"抽拉式平滑阶梯镜面金圆柱内管，带定位小凸点","front_craft":"香槟亮金 #DEBA76 折角窗框、单框「望舒」印章、双梅花斜枝、祥云与 WANGSHU 衬线字标"}',
  'WangShu WS-LIP-001 luxury lipstick: slender 3.93:1 warm ivory porcelain square outer case (#F4EBDE, 20.5x20.5x68.5mm) crowned with a 12mm mirror-gold dome knob finial (total height 80.5mm), delicate champagne-gold (#DEBA76) corner frame, single-frame seal, twin plum blossom branch and WANGSHU serif wordmark silk-screened on the front; pull-out stepped mirror-gold cylindrical inner tube.',
  '东方温润白瓷方管触感 × 顶部 12mm 鎏金圆顶建筑美学；经典缎光正红显白不拔干，契合俄罗斯与中亚高定晚宴及日常通勤气场（严禁宣称 100%不掉色 或 治疗唇炎）。',
  'https://pub-cb8085d07cfe416b8c57376aa354818b.r2.dev/sku/WS-LIP-001/master-packshots/20261214_212030_WS-LIP-001_master_01_front.png',
  '',
  '在售主力',
  '2026-12-15T12:00:00Z'
);

-- 官方母版白底图 (Master Packshots)
INSERT OR REPLACE INTO sku_assets (id, sku_id, asset_role, sub_key, title, usage_note, r2_url, orig_r2_url, sort_order, created_at) VALUES
('sa_ws001_pack_01', 'WS-LIP-001', 'packshot', '01_front', '官方母版白底图 · 闭合正面（3.93:1 标准比例）', '用于静物主视觉、多图融合时的管身正面丝印纹样锚定', 'https://pub-cb8085d07cfe416b8c57376aa354818b.r2.dev/sku/WS-LIP-001/master-packshots/20261214_212030_WS-LIP-001_master_01_front.png', '', 1, '2026-12-14T21:20:30Z'),
('sa_ws001_pack_04', 'WS-LIP-001', 'packshot', '04_open_dual_tube', '官方母版白底图 · 抽出双管与阶梯镜面金内管', '用于开盖上妆镜头、展示抽拉阶梯金内管与膏体结构锚定', 'https://pub-cb8085d07cfe416b8c57376aa354818b.r2.dev/sku/WS-LIP-001/master-packshots/20261214_212235_WS-LIP-001_master_04_open_dual_tube.png', '', 2, '2026-12-14T21:22:35Z');

-- 手持真实比例参考图 (Handheld Scale Refs)
INSERT OR REPLACE INTO sku_assets (id, sku_id, asset_role, sub_key, title, usage_note, r2_url, orig_r2_url, sort_order, created_at) VALUES
('sa_ws001_hand_01', 'WS-LIP-001', 'handheld_ref', '01_closed_front', '手持闭合正面比例参考', '单手指尖轻捏 80.5mm 真实尺度，防止 AI 放大或缩窄管身', 'https://pub-cb8085d07cfe416b8c57376aa354818b.r2.dev/sku/WS-LIP-001/handheld-scale-refs/20261214_231102_WS-LIP-001_handheld_01_closed_front.jpg', '', 1, '2026-12-14T23:11:02Z'),
('sa_ws001_hand_02', 'WS-LIP-001', 'handheld_ref', '02_closed_3quarter', '手持闭合半侧面比例参考', '展示 20.5mm 方管厚薄与指尖尺度', 'https://pub-cb8085d07cfe416b8c57376aa354818b.r2.dev/sku/WS-LIP-001/handheld-scale-refs/20261214_231108_WS-LIP-001_handheld_02_closed_3quarter.jpg', '', 2, '2026-12-14T23:11:08Z'),
('sa_ws001_hand_03', 'WS-LIP-001', 'handheld_ref', '03_closed_tilted', '手持闭合斜角比例参考', '展示瓷身正面纹样与掌心尺度', 'https://pub-cb8085d07cfe416b8c57376aa354818b.r2.dev/sku/WS-LIP-001/handheld-scale-refs/20261214_231115_WS-LIP-001_handheld_03_closed_tilted.jpg', '', 3, '2026-12-14T23:11:15Z'),
('sa_ws001_hand_04', 'WS-LIP-001', 'handheld_ref', '04_inner_tube_angled', '手持镜面金内管斜握参考', '阶梯圆柱 + 定位小凸点 + 圆顶底座握姿', 'https://pub-cb8085d07cfe416b8c57376aa354818b.r2.dev/sku/WS-LIP-001/handheld-scale-refs/20261214_231121_WS-LIP-001_handheld_04_inner_tube_angled.jpg', '', 4, '2026-12-14T23:11:21Z'),
('sa_ws001_hand_05', 'WS-LIP-001', 'handheld_ref', '05_inner_tube_upright', '手持镜面金内管竖直参考', '对镜上妆握持真实比例', 'https://pub-cb8085d07cfe416b8c57376aa354818b.r2.dev/sku/WS-LIP-001/handheld-scale-refs/20261214_231126_WS-LIP-001_handheld_05_inner_tube_upright.jpg', '', 5, '2026-12-14T23:11:26Z'),
('sa_ws001_hand_06', 'WS-LIP-001', 'handheld_ref', '06_pullout_demo', '手持抽拉结构与圆形开口参考', '内管从瓷白方管抽出实拍动作参考', 'https://pub-cb8085d07cfe416b8c57376aa354818b.r2.dev/sku/WS-LIP-001/handheld-scale-refs/20261214_231131_WS-LIP-001_handheld_06_pullout_demo.jpg', '', 6, '2026-12-14T23:11:31Z');

-- 品牌透明 VI 字标与印章库 (GLOBAL_VI)
INSERT OR REPLACE INTO sku_assets (id, sku_id, asset_role, sub_key, title, usage_note, r2_url, orig_r2_url, sort_order, created_at) VALUES
('sa_vi_01', 'GLOBAL_VI', 'brand_vi', '01_wangshu_wordmark_gold', 'WANGSHU 英文鎏金主字标（横版衬线透明底）', '视频片尾定版主标、平面广告海报横版主 Logo', 'https://pub-cb8085d07cfe416b8c57376aa354818b.r2.dev/brand/vi/20261214_223757_01_wangshu_wordmark_gold_transparent.png', 'https://pub-cb8085d07cfe416b8c57376aa354818b.r2.dev/brand/vi/20261214_223755_01_wangshu_wordmark_gold_orig.jpg', 1, '2026-12-14T22:37:57Z'),
('sa_vi_02', 'GLOBAL_VI', 'brand_vi', '02_wangshu_seal_gold_single', '「望舒」单框鎏金印章（竖版透明底）', '与 WS-LIP-001 管身一致，适合浅色/暖瓷背景与高定片尾落款', 'https://pub-cb8085d07cfe416b8c57376aa354818b.r2.dev/brand/vi/20261214_223758_02_wangshu_seal_gold_single_transparent.png', 'https://pub-cb8085d07cfe416b8c57376aa354818b.r2.dev/brand/vi/20261214_223755_02_wangshu_seal_gold_single_orig.jpg', 2, '2026-12-14T22:37:58Z'),
('sa_vi_03', 'GLOBAL_VI', 'brand_vi', '03_wangshu_seal_gold_double', '「望舒」双框鎏金印章（竖版透明底）', '更具仪式感的双线边框版，适合礼盒/品牌大片角落印记', 'https://pub-cb8085d07cfe416b8c57376aa354818b.r2.dev/brand/vi/20261214_223757_03_wangshu_seal_gold_double_transparent.png', 'https://pub-cb8085d07cfe416b8c57376aa354818b.r2.dev/brand/vi/20261214_223755_03_wangshu_seal_gold_double_orig.jpg', 3, '2026-12-14T22:37:57Z'),
('sa_vi_04', 'GLOBAL_VI', 'brand_vi', '04_wangshu_seal_red_single', '「望舒」单框朱红印章（阳文·细框透明底）', '极简现代东方点睛红印，适合纯白/暖象牙瓷大片角标', 'https://pub-cb8085d07cfe416b8c57376aa354818b.r2.dev/brand/vi/20261214_223758_04_wangshu_seal_red_single_transparent.png', 'https://pub-cb8085d07cfe416b8c57376aa354818b.r2.dev/brand/vi/20261214_223755_04_wangshu_seal_red_single_orig.jpg', 4, '2026-12-14T22:37:58Z'),
('sa_vi_05', 'GLOBAL_VI', 'brand_vi', '05_wangshu_seal_red_double', '「望舒」双框朱红印章（阳文·双框透明底）', '传统印章层次感更强，适合节日/礼赠视觉主落款', 'https://pub-cb8085d07cfe416b8c57376aa354818b.r2.dev/brand/vi/20261214_223758_05_wangshu_seal_red_double_transparent.png', 'https://pub-cb8085d07cfe416b8c57376aa354818b.r2.dev/brand/vi/20261214_223755_05_wangshu_seal_red_double_orig.jpg', 5, '2026-12-14T22:37:58Z'),
('sa_vi_06', 'GLOBAL_VI', 'brand_vi', '06_wangshu_seal_red_inverse', '「望舒」朱红底白字印章（阴文·印泥质感透明底）', '高辨识度满底红印，适合纯白极简背景强聚焦点睛', 'https://pub-cb8085d07cfe416b8c57376aa354818b.r2.dev/brand/vi/20261214_223759_06_wangshu_seal_red_inverse_transparent.png', 'https://pub-cb8085d07cfe416b8c57376aa354818b.r2.dev/brand/vi/20261214_223755_06_wangshu_seal_red_inverse_orig.png', 6, '2026-12-14T22:37:59Z');

-- 补齐既有标杆视频企划 B02-B2_v3 的 SKU 绑定、脚本摘要与俄语字幕
UPDATE projects
SET sku_id = 'WS-LIP-001',
    campaign_type = 'video',
    aspect_ratio = '9:16',
    script_body = '【单时空微电影 SOP v3.1】《门开之前 / За секунду до выхода》\n场景：3200K 暖洞石剧院化妆前厅 + 暗胡桃木大门金色门缝光。\n造型：EU-03 Mila，哑光黑丝绒 V 领西装裙，不使用任何古装或影楼道具。\n分镜节奏：M-A 洞石前厅素唇深呼吸起势 → M-B 100mm 鼻下微距素唇基准 → M-C 50mm 镜前经典缎光正红唇抿匀定场 → M-D 35mm 推门步入金色大厅散景。',
    subtitles_json = '[{"start":0.4,"end":3.1,"text":"Тишина за секунду до выхода."},{"start":5.8,"end":9.0,"text":"Один штрих — и образ завершён."},{"start":9.3,"end":12.8,"text":"WANGSHU · Восточная роскошь"}]'
WHERE id = 'B02-B2_v3';

UPDATE shots SET ru_subtitle = 'Тишина за секунду до выхода.' WHERE id = 'B02-B2_v3_M-A';
UPDATE shots SET ru_subtitle = '' WHERE id = 'B02-B2_v3_M-B';
UPDATE shots SET ru_subtitle = 'Один штрих — и образ завершён.', include_product = 1, product_ref_url = 'https://pub-cb8085d07cfe416b8c57376aa354818b.r2.dev/sku/WS-LIP-001/handheld-scale-refs/20261214_231126_WS-LIP-001_handheld_05_inner_tube_upright.jpg' WHERE id = 'B02-B2_v3_M-C';
UPDATE shots SET ru_subtitle = 'WANGSHU · Восточная роскошь' WHERE id = 'B02-B2_v3_M-D';

-- 预置首个 SKU 平面广告企划 (Ad Image Campaign)，开箱演示平面 KV / 模特+产品同框 / 静物组图流
INSERT OR IGNORE INTO projects (
  id, code, title, sku_id, campaign_type, aspect_ratio,
  model_id, model_name, model_ref_url, notion_page_id, status, sheet_r2_url,
  script_body, vi_overlay_key, brief_json, updated_at
) VALUES (
  'IMG-WS001-KV1',
  'IMG-WS001-KV1',
  'WS-LIP-001 冬季剧院高定平面 KV & 电商视觉组图',
  'WS-LIP-001',
  'image',
  '4:5',
  'EU-03',
  'EU-03 · Mila · 白种摩登年轻时尚',
  'https://pub-cb8085d07cfe416b8c57376aa354818b.r2.dev/models/signed/EU-03/20261214_220556_EU-03_02_3quarter_left.png',
  '',
  '制作中',
  '',
  '面向俄罗斯 VK / Telegram 与电商主图的高定平面组图：\nKV-1 主视觉人物持管特写（模特锁脸 + 手持 80.5mm 比例锚定）\nKV-2 暖洞石与暗胡桃木建筑光影静物大片（官方白底母版多图融合）\nKV-3 经典缎光正红唇部质感微距海报（叠加 WANGSHU 鎏金主字标落版）',
  '01_wangshu_wordmark_gold',
  '{"channels":["VK","Instagram","Ozon / Золотое Яблоко"],"market":"RU & CIS","deliverables":"KV海报 + 静物大片 + 唇妆微距"}',
  '2026-12-15T12:10:00Z'
);

INSERT OR IGNORE INTO shots (
  id, project_id, code, sort_order, title, lip_state, default_motion_prompt, edit_duration,
  include_product, product_ref_url, model_angle, aspect_ratio, ru_subtitle
) VALUES
(
  'IMG-WS001-KV1_KV-1', 'IMG-WS001-KV1', 'KV-1', 1,
  '版位 1 · 模特持管主视觉海报（EU-03 + 手持闭合方管同框融合）',
  '经典缎光正红（涂后）', '', 0, 1,
  'https://pub-cb8085d07cfe416b8c57376aa354818b.r2.dev/sku/WS-LIP-001/handheld-scale-refs/20261214_231102_WS-LIP-001_handheld_01_closed_front.jpg',
  '02_3quarter_left', '4:5', 'Шёлковый алый · Фарфор и золото'
),
(
  'IMG-WS001-KV1_KV-2', 'IMG-WS001-KV1', 'KV-2', 2,
  '版位 2 · 暖洞石建筑感静物台面（双管抽出阶梯金内管特写）',
  '产品高定静物', '', 0, 1,
  'https://pub-cb8085d07cfe416b8c57376aa354818b.r2.dev/sku/WS-LIP-001/master-packshots/20261214_212235_WS-LIP-001_master_04_open_dual_tube.png',
  '01_front', '1:1', 'WANGSHU · WS-LIP-001'
),
(
  'IMG-WS001-KV1_KV-3', 'IMG-WS001-KV1', 'KV-3', 3,
  '版位 3 · 缎光正红妆效特写落版海报（可在线叠加鎏金字标与红印）',
  '经典缎光正红（涂后）', '', 0, 0,
  '',
  '02_3quarter_left', '9:16', 'За секунду до выхода'
);

INSERT OR IGNORE INTO variants (
  id, project_id, shot_id, shot_code, version, parent_variant_id, r2_url, prompt, tweak_note,
  engine, status, created_by, locked_by, sku_id, media_type, aspect_ratio, ref_urls_json, created_at
) VALUES
(
  'var_img_kv1_v1', 'IMG-WS001-KV1', 'IMG-WS001-KV1_KV-1', 'KV-1', 1, '',
  'https://pub-cb8085d07cfe416b8c57376aa354818b.r2.dev/drafts/continuity_masters/B02-B2_v3/20261215_082644_B02-B2_v3_MC_50mm_mirror_red_lips.png',
  'Luxury Oriental haute couture cosmetics key visual portrait of EU-03 Mila in matte-black velvet blazer with classic satin true-red lips inside warm 3200K travertine vestibule. Smooth, gently rounded natural chin with NO chin cleft and NO chin dimple.',
  '人物妆效基准图（可用 Flux Kontext Multi 融合手持 WS-LIP-001 参考图）',
  'fal:flux-kontext', 'candidate', 'system', '', 'WS-LIP-001', 'image', '4:5',
  '["https://pub-cb8085d07cfe416b8c57376aa354818b.r2.dev/models/signed/EU-03/20261214_220556_EU-03_02_3quarter_left.png"]',
  '2026-12-15T12:10:00Z'
),
(
  'var_img_kv2_v1', 'IMG-WS001-KV1', 'IMG-WS001-KV1_KV-2', 'KV-2', 1, '',
  'https://pub-cb8085d07cfe416b8c57376aa354818b.r2.dev/sku/WS-LIP-001/master-packshots/20261214_212235_WS-LIP-001_master_04_open_dual_tube.png',
  'Official master packshot of WangShu WS-LIP-001 open dual tube showing warm ivory porcelain square outer case (#F4EBDE) and stepped mirror-gold inner cylinder.',
  '官方双管抽出母版基准（可一键送入洞石光影场景重绘或抠透明底）',
  'master-packshot', 'locked', 'system', 'chris', 'WS-LIP-001', 'image', '1:1',
  '["https://pub-cb8085d07cfe416b8c57376aa354818b.r2.dev/sku/WS-LIP-001/master-packshots/20261214_212235_WS-LIP-001_master_04_open_dual_tube.png"]',
  '2026-12-15T12:10:00Z'
),
(
  'var_img_kv3_v1', 'IMG-WS001-KV1', 'IMG-WS001-KV1_KV-3', 'KV-3', 1, '',
  'https://pub-cb8085d07cfe416b8c57376aa354818b.r2.dev/drafts/continuity_masters/B02-B2_v3/20261215_082644_B02-B2_v3_MD_35mm_door_exit_red_lips.png',
  '35mm European cinema medium close-up of EU-03 Mila in matte-black velvet blazer and classic satin true-red lipstick stepping into warm golden foyer bokeh. Smooth, gently rounded natural chin with NO chin cleft and NO chin dimple.',
  '可直接打开「品牌 VI 落版合成器」叠加鎏金 WANGSHU 字标与俄语标题生成成品海报',
  'fal:flux-kontext', 'locked', 'system', 'chris', 'WS-LIP-001', 'image', '9:16',
  '[]',
  '2026-12-15T12:10:00Z'
);

-- 预置 Notion 核心总控文档索引（同步 Notion 后自动刷新实时正文）
INSERT OR IGNORE INTO notion_docs (id, doc_key, title, content_text, notion_url, updated_at) VALUES
('4365ccb825118107a2b1f93665cb3a19', 'page_00_master', '00 · 望舒 WangShu 品牌视觉与内容中台总控台', '现代东方奢侈美学（面向俄罗斯与中亚市场）：暖洞石、暗胡桃木、哑光黑丝绒、暖象牙瓷白 #F4EBDE 与香槟亮金 #DEBA76。严禁古装/汉服/影楼风/亚克力。', 'https://www.notion.so/4365ccb825118107a2b1f93665cb3a19', '2026-12-15T12:00:00Z'),
('4365ccb82511814cb15ddd952e50105d', 'page_01_roles', '01 · 团队角色权限与协同审片规范', '主理人（终审锁定定稿）、视觉导演（母板连续性把控与微调指导）、FCP 后期（多 Take 试演剪辑、俄语字幕与金标合成）。', 'https://www.notion.so/4365ccb82511814cb15ddd952e50105d', '2026-12-15T12:00:00Z'),
('4365ccb8251181ae8930c48c00ecabc4', 'page_02_sop', '02 · 商用广告图文 & 视频 SOP v3.1 标准流水线', 'Step 1 脚本/企划 CI 合规巡检 → Step 2 SKU 锚定与树状母板/多图融合生成 → Step 3 同屏审片微调与 VI 落版 → Step 4 多引擎视频化试拍 → Step 5 FCPXML 多轨工程交付。', 'https://www.notion.so/4365ccb8251181ae8930c48c00ecabc4', '2026-12-15T12:00:00Z');
