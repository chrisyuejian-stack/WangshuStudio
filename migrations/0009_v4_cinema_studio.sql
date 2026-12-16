-- WangShu Creative OS v4.0 — 4-Stage Cinema Studio, Seedance 2.5 / Kling O3 Pro / Act-Two / SeedVR2 & 3-Track Finish

ALTER TABLE jobs ADD COLUMN upscaled_r2_url TEXT DEFAULT '';
ALTER TABLE jobs ADD COLUMN audio_offset_sec REAL DEFAULT 0;
ALTER TABLE jobs ADD COLUMN hero_parent_job_id TEXT DEFAULT '';
ALTER TABLE jobs ADD COLUMN camera_control_json TEXT DEFAULT '';

ALTER TABLE projects ADD COLUMN elements_json TEXT DEFAULT '[]';
ALTER TABLE projects ADD COLUMN room_tone_r2_url TEXT DEFAULT '';
ALTER TABLE projects ADD COLUMN lut_preset TEXT DEFAULT 'wangshu_3200k';
