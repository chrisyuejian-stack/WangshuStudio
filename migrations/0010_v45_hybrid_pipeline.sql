-- WangShu Creative OS v4.5 — 三轨混合制作流水线（AI 剧情 / 实拍光影融合 / C 轨局部换物）+ 眼神/视角语义标签 + 手机单次实拍上传令牌

ALTER TABLE shots ADD COLUMN shot_mode TEXT DEFAULT 'ai_story';
ALTER TABLE shots ADD COLUMN gaze_mode TEXT DEFAULT 'off_camera';
ALTER TABLE shots ADD COLUMN live_plate_r2_url TEXT DEFAULT '';
ALTER TABLE shots ADD COLUMN live_shoot_guide_json TEXT DEFAULT '{}';

ALTER TABLE sku_assets ADD COLUMN view_tag TEXT DEFAULT 'packshot';
UPDATE sku_assets SET view_tag = 'lifestyle' WHERE asset_role = 'handheld_ref';
UPDATE sku_assets SET view_tag = 'packshot' WHERE asset_role = 'packshot' AND COALESCE(view_tag, '') = '';

ALTER TABLE signed_models ADD COLUMN gaze_tags_json TEXT DEFAULT '{}';

ALTER TABLE r2_objects ADD COLUMN gaze_tag TEXT DEFAULT '';
ALTER TABLE r2_objects ADD COLUMN view_tag TEXT DEFAULT '';

CREATE TABLE IF NOT EXISTS live_upload_tokens (
  token TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  shot_id TEXT NOT NULL,
  shot_code TEXT DEFAULT '',
  sku_id TEXT DEFAULT 'WS-LIP-001',
  created_by TEXT DEFAULT 'chris',
  expires_at TEXT NOT NULL,
  used_at TEXT DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_live_upload_tokens_shot ON live_upload_tokens(shot_id, expires_at);
