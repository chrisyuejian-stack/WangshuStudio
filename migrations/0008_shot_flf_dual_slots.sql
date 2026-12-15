-- WangShu Creative OS v3.6 — 分镜「首帧 + 尾帧 (FLF)」双定稿槽位升级
-- 1. variants 增加 frame_role ('start' | 'end')，区分同一分镜的首帧候选与尾帧候选
-- 2. shots 增加 locked_start_variant_id / locked_end_variant_id，支持单镜同时锁定首帧与可选尾帧

ALTER TABLE variants ADD COLUMN frame_role TEXT DEFAULT 'start';
ALTER TABLE shots ADD COLUMN locked_start_variant_id TEXT DEFAULT '';
ALTER TABLE shots ADD COLUMN locked_end_variant_id TEXT DEFAULT '';

-- 将历史已定稿变体平滑回填至各分镜的 locked_start_variant_id
UPDATE shots
SET locked_start_variant_id = COALESCE(
  (SELECT v.id FROM variants v WHERE v.shot_id = shots.id AND v.status = 'locked' ORDER BY v.version DESC LIMIT 1),
  ''
)
WHERE COALESCE(locked_start_variant_id, '') = '';
