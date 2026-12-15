-- =============================================================================
-- 望舒 (WangShu) Creative OS v3.2 — 红队全量加固 & R2 类 Notion 全域资产台迁移
-- 核心升级：
--   1. 画布节点/连线主键改为 (project_id, id)，消除跨项目主键冲突；projects 增加 graph_revision 乐观锁
--   2. activity_logs 增加单调递增 seq 游标，消除时间戳边界漏事件
--   3. 新增 auth_rate_limits 登录限速表；variants 增加 (shot_id, version) 唯一约束与 source_job_id / qc_detail_json
--   4. jobs 增加 created_by_actor、actual_duration_sec、has_audio
--   5. 扩展 r2_objects 并新增 7 张类 Notion DAM 资产表（tags / relations / collections / rules / views / audit_log）
-- =============================================================================

-- 1. 重建 canvas_nodes：复合主键 (project_id, id)
CREATE TABLE IF NOT EXISTS canvas_nodes_v32 (
  id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  node_type TEXT NOT NULL,
  ref_id TEXT DEFAULT '',
  label TEXT NOT NULL,
  pos_x REAL DEFAULT 0,
  pos_y REAL DEFAULT 0,
  config_json TEXT DEFAULT '{}',
  updated_at TEXT NOT NULL,
  PRIMARY KEY (project_id, id)
);
INSERT OR IGNORE INTO canvas_nodes_v32 (id, project_id, node_type, ref_id, label, pos_x, pos_y, config_json, updated_at)
SELECT id, project_id, node_type, ref_id, label, pos_x, pos_y, config_json, updated_at FROM canvas_nodes;
DROP TABLE IF EXISTS canvas_nodes;
ALTER TABLE canvas_nodes_v32 RENAME TO canvas_nodes;
CREATE INDEX IF NOT EXISTS idx_canvas_nodes_project ON canvas_nodes(project_id, node_type);

-- 2. 重建 canvas_edges：复合主键 (project_id, id)
CREATE TABLE IF NOT EXISTS canvas_edges_v32 (
  id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  source_node_id TEXT NOT NULL,
  target_node_id TEXT NOT NULL,
  edge_type TEXT NOT NULL,
  sort_order INTEGER DEFAULT 1,
  created_at TEXT NOT NULL,
  PRIMARY KEY (project_id, id)
);
INSERT OR IGNORE INTO canvas_edges_v32 (id, project_id, source_node_id, target_node_id, edge_type, sort_order, created_at)
SELECT id, project_id, source_node_id, target_node_id, edge_type, sort_order, created_at FROM canvas_edges;
DROP TABLE IF EXISTS canvas_edges;
ALTER TABLE canvas_edges_v32 RENAME TO canvas_edges;
CREATE INDEX IF NOT EXISTS idx_canvas_edges_project ON canvas_edges(project_id, edge_type, sort_order);

-- 3. 重建 activity_logs：增加单调递增 seq 游标（供 Live 实时同步零漏事件拉取）
CREATE TABLE IF NOT EXISTS activity_logs_v32 (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT UNIQUE NOT NULL,
  project_id TEXT NOT NULL,
  actor TEXT NOT NULL,
  action_type TEXT NOT NULL,
  target_type TEXT DEFAULT '',
  target_id TEXT DEFAULT '',
  summary TEXT NOT NULL,
  detail_json TEXT DEFAULT '{}',
  created_at TEXT NOT NULL
);
INSERT OR IGNORE INTO activity_logs_v32 (id, project_id, actor, action_type, target_type, target_id, summary, detail_json, created_at)
SELECT id, project_id, actor, action_type, target_type, target_id, summary, detail_json, created_at
FROM activity_logs ORDER BY created_at ASC;
DROP TABLE IF EXISTS activity_logs;
ALTER TABLE activity_logs_v32 RENAME TO activity_logs;
CREATE INDEX IF NOT EXISTS idx_activity_logs_project_seq ON activity_logs(project_id, seq ASC);
CREATE INDEX IF NOT EXISTS idx_activity_logs_project_time ON activity_logs(project_id, created_at DESC);

-- 4. 登录防爆破限速表（按 IP + 用户名计数）
CREATE TABLE IF NOT EXISTS auth_rate_limits (
  rate_key TEXT PRIMARY KEY,
  fail_count INTEGER DEFAULT 0,
  window_start INTEGER NOT NULL,
  locked_until INTEGER DEFAULT 0
);

-- 5. projects / jobs / variants 增量字段与唯一索引
ALTER TABLE projects ADD COLUMN graph_revision INTEGER DEFAULT 1;
ALTER TABLE jobs ADD COLUMN created_by_actor TEXT DEFAULT 'human';
ALTER TABLE jobs ADD COLUMN actual_duration_sec REAL DEFAULT NULL;
ALTER TABLE jobs ADD COLUMN has_audio INTEGER DEFAULT 0;
ALTER TABLE variants ADD COLUMN source_job_id TEXT DEFAULT '';
ALTER TABLE variants ADD COLUMN qc_detail_json TEXT DEFAULT '{}';
CREATE UNIQUE INDEX IF NOT EXISTS idx_variants_shot_version ON variants(shot_id, version);

-- 6. 扩展 r2_objects 为类 Notion 逻辑资产主表
ALTER TABLE r2_objects ADD COLUMN display_title TEXT DEFAULT '';
ALTER TABLE r2_objects ADD COLUMN asset_kind TEXT DEFAULT 'other';
ALTER TABLE r2_objects ADD COLUMN shot_code TEXT DEFAULT '';
ALTER TABLE r2_objects ADD COLUMN version INTEGER DEFAULT NULL;
ALTER TABLE r2_objects ADD COLUMN model_code TEXT DEFAULT '';
ALTER TABLE r2_objects ADD COLUMN review_status TEXT DEFAULT '待筛选';
ALTER TABLE r2_objects ADD COLUMN qc_status TEXT DEFAULT 'ok';
ALTER TABLE r2_objects ADD COLUMN qc_detail_json TEXT DEFAULT '{}';
ALTER TABLE r2_objects ADD COLUMN width INTEGER DEFAULT 0;
ALTER TABLE r2_objects ADD COLUMN height INTEGER DEFAULT 0;
ALTER TABLE r2_objects ADD COLUMN duration_sec REAL DEFAULT 0;
ALTER TABLE r2_objects ADD COLUMN sha256 TEXT DEFAULT '';
ALTER TABLE r2_objects ADD COLUMN owner TEXT DEFAULT '';
ALTER TABLE r2_objects ADD COLUMN is_missing INTEGER DEFAULT 0;
ALTER TABLE r2_objects ADD COLUMN manual_override INTEGER DEFAULT 0;
ALTER TABLE r2_objects ADD COLUMN updated_at TEXT DEFAULT '';

CREATE INDEX IF NOT EXISTS idx_r2_objects_kind_status ON r2_objects(asset_kind, review_status, qc_status);
CREATE INDEX IF NOT EXISTS idx_r2_objects_sku_proj ON r2_objects(sku_id, project_id, uploaded_at DESC);

-- 7. 类 Notion DAM 扩展表：自由标签、血缘关系、智能集合、自动归类规则、保存视图、可撤销批量审计
CREATE TABLE IF NOT EXISTS asset_tags (
  id TEXT PRIMARY KEY,
  name TEXT UNIQUE NOT NULL,
  color TEXT DEFAULT 'gold',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS asset_tag_links (
  r2_key TEXT NOT NULL,
  tag_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (r2_key, tag_id)
);
CREATE INDEX IF NOT EXISTS idx_asset_tag_links_tag ON asset_tag_links(tag_id);

CREATE TABLE IF NOT EXISTS asset_relations (
  id TEXT PRIMARY KEY,
  from_key TEXT NOT NULL,
  to_key TEXT NOT NULL,
  relation_type TEXT NOT NULL,   -- derived_from | reference_used | frame_of | take_of | locked_master
  meta_json TEXT DEFAULT '{}',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_asset_relations_from ON asset_relations(from_key);
CREATE INDEX IF NOT EXISTS idx_asset_relations_to ON asset_relations(to_key);

CREATE TABLE IF NOT EXISTS asset_collections (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  icon TEXT DEFAULT '◈',
  filter_json TEXT NOT NULL,
  sort_order INTEGER DEFAULT 1,
  is_builtin INTEGER DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS asset_rules (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  match_json TEXT NOT NULL,
  action_json TEXT NOT NULL,
  enabled INTEGER DEFAULT 1,
  sort_order INTEGER DEFAULT 1,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS asset_views (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  view_type TEXT NOT NULL,       -- gallery | table | board
  config_json TEXT NOT NULL,
  created_by TEXT DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS asset_audit_log (
  id TEXT PRIMARY KEY,
  actor TEXT NOT NULL,
  action_type TEXT NOT NULL,     -- batch_update | claim_batch | rules_apply
  affected_keys_json TEXT NOT NULL,
  prev_snapshot_json TEXT NOT NULL,
  next_patch_json TEXT NOT NULL,
  undone INTEGER DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_asset_audit_time ON asset_audit_log(created_at DESC);

-- =============================================================================
-- 预置望舒业务专用标签、智能集合、自动归类规则与默认视图
-- =============================================================================

INSERT OR IGNORE INTO asset_tags (id, name, color, created_at) VALUES
('tag_handheld', '手持比例', 'gold', '2026-12-15T14:50:00Z'),
('tag_pullout', '抽拉内管', 'gold', '2026-12-15T14:50:00Z'),
('tag_closed', '闭合方管', 'ivory', '2026-12-15T14:50:00Z'),
('tag_black_frame', '黑帧嫌疑', 'crimson', '2026-12-15T14:50:00Z'),
('tag_human_locked', '人工锁定', 'ok', '2026-12-15T14:50:00Z'),
('tag_eu03', 'EU-03 Mila', 'gold', '2026-12-15T14:50:00Z'),
('tag_eliminated_warn', '淘汰模特警惕', 'crimson', '2026-12-15T14:50:00Z');

INSERT OR IGNORE INTO asset_collections (id, title, icon, filter_json, sort_order, is_builtin, created_at) VALUES
('col_all', '全部全域资产', '❖', '{}', 1, 1, '2026-12-15T14:50:00Z'),
('col_black_frame', '黑帧 / 纯黑嫌疑', '⚠', '{"qc_status_not":"ok"}', 2, 1, '2026-12-15T14:50:00Z'),
('col_orphan', '孤儿待认领资产', '◎', '{"link_status":"orphan"}', 3, 1, '2026-12-15T14:50:00Z'),
('col_handheld', '手持比例基准', '✋', '{"asset_kind":"handheld_ref"}', 4, 1, '2026-12-15T14:50:00Z'),
('col_sku_pack', 'SKU 基准包 & VI', '▣', '{"asset_kinds":["packshot","handheld_ref","vi"]}', 5, 1, '2026-12-15T14:50:00Z'),
('col_locked_masters', '人工锁定母板', '★', '{"manual_override":1}', 6, 1, '2026-12-15T14:50:00Z'),
('col_shot_tree', '镜头版本树 & 视频', '▶', '{"asset_kinds":["master","video_take","frame"]}', 7, 1, '2026-12-15T14:50:00Z'),
('col_eliminated_warn', '淘汰模特排查（只提示）', '⚑', '{"eliminated_model_hit":true}', 8, 1, '2026-12-15T14:50:00Z');

INSERT OR IGNORE INTO asset_rules (id, name, match_json, action_json, enabled, sort_order, created_at) VALUES
('rule_continuity_proj', '连续性母板路径自动识别项目与类型', '{"path_regex":"drafts/continuity_masters/([^/]+)/"}', '{"asset_kind":"master","project_from_group":1}', 1, 1, '2026-12-15T14:50:00Z'),
('rule_handheld_ref', '文件名含 handheld 自动标为手持比例基准', '{"path_contains":"handheld"}', '{"asset_kind":"handheld_ref","add_tag":"tag_handheld"}', 1, 2, '2026-12-15T14:50:00Z'),
('rule_packshot', 'master-packshots 目录自动标为白底母版', '{"path_contains":"master-packshots"}', '{"asset_kind":"packshot"}', 1, 3, '2026-12-15T14:50:00Z'),
('rule_brand_vi', 'brand/vi 目录自动标为品牌透明 VI', '{"path_contains":"brand/vi"}', '{"asset_kind":"vi"}', 1, 4, '2026-12-15T14:50:00Z'),
('rule_black_frame_discard', '黑帧 QC 异常自动标为废弃并打标', '{"qc_status":"black_frame"}', '{"review_status":"废弃","add_tag":"tag_black_frame"}', 1, 5, '2026-12-15T14:50:00Z');

INSERT OR IGNORE INTO asset_views (id, title, view_type, config_json, created_by, created_at) VALUES
('view_gallery_default', '画廊视图 (Gallery)', 'gallery', '{"sort":"uploaded_at_desc"}', 'system', '2026-12-15T14:50:00Z'),
('view_table_default', '全属性表格 (Table)', 'table', '{"sort":"uploaded_at_desc"}', 'system', '2026-12-15T14:50:00Z'),
('view_board_review', '审片状态看板 (Board)', 'board', '{"group_by":"review_status"}', 'system', '2026-12-15T14:50:00Z');
