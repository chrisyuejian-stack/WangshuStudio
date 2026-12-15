-- WangShu Creative OS v3.5 — 视频无损入点/出点裁切 (Smart Trim) 字段
-- 支持在 jobs 表直接记录每个视频 Take（含实拍 live:camera 与 AI 视频）的入点/出点秒数，直通粗剪连播与 FCPXML 导出

ALTER TABLE jobs ADD COLUMN trim_in_sec REAL DEFAULT 0;
ALTER TABLE jobs ADD COLUMN trim_out_sec REAL;
