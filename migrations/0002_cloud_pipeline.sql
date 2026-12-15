-- 望舒 (WangShu) 云端自动化引擎升级迁移 (v2.0)
-- 将原 Mac mini 脚本能力（Notion 同步、签约模特库、品牌 CI 巡检、树状批量生图）迁入 Cloudflare D1

CREATE TABLE IF NOT EXISTS signed_models (
  code TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  notion_page_id TEXT DEFAULT '',
  angles_json TEXT NOT NULL,
  primary_r2_url TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ci_reports (
  id TEXT PRIMARY KEY,
  notion_page_id TEXT NOT NULL,
  title TEXT NOT NULL,
  status TEXT NOT NULL, -- PASS | FAIL
  issues_json TEXT DEFAULT '[]',
  checked_by TEXT NOT NULL,
  checked_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_ci_reports_time ON ci_reports(checked_at DESC);

-- 预置 3 位望舒签约数字模特 R2 基准图（后续可通过云端 Notion 一键同步自动刷新）
INSERT OR IGNORE INTO signed_models (code, title, notion_page_id, angles_json, primary_r2_url, updated_at) VALUES
(
  'EU-03',
  'EU-03 · Mila · 白种摩登年轻时尚',
  '',
  '{"02_3quarter_left":"https://pub-cb8085d07cfe416b8c57376aa354818b.r2.dev/models/signed/EU-03/20261214_220556_EU-03_02_3quarter_left.png","00_master":"https://pub-cb8085d07cfe416b8c57376aa354818b.r2.dev/models/signed/EU-03/20261214_220556_EU-03_02_3quarter_left.png"}',
  'https://pub-cb8085d07cfe416b8c57376aa354818b.r2.dev/models/signed/EU-03/20261214_220556_EU-03_02_3quarter_left.png',
  '2026-12-15T10:00:00Z'
),
(
  'EU-01',
  'EU-01 · Alina · 东欧清冷知性大女主',
  '',
  '{"01_front":"https://pub-cb8085d07cfe416b8c57376aa354818b.r2.dev/models/signed/EU-01/20261214_220555_EU-01_01_front.png","00_master":"https://pub-cb8085d07cfe416b8c57376aa354818b.r2.dev/models/signed/EU-01/20261214_220555_EU-01_01_front.png"}',
  'https://pub-cb8085d07cfe416b8c57376aa354818b.r2.dev/models/signed/EU-01/20261214_220555_EU-01_01_front.png',
  '2026-12-15T10:00:00Z'
),
(
  'AS-03',
  'AS-03 · Yue · 东方清冷骨相高定',
  '',
  '{"01_front":"https://pub-cb8085d07cfe416b8c57376aa354818b.r2.dev/models/signed/AS-03/20261214_220618_AS-03_01_front.png","00_master":"https://pub-cb8085d07cfe416b8c57376aa354818b.r2.dev/models/signed/AS-03/20261214_220618_AS-03_01_front.png"}',
  'https://pub-cb8085d07cfe416b8c57376aa354818b.r2.dev/models/signed/AS-03/20261214_220618_AS-03_01_front.png',
  '2026-12-15T10:00:00Z'
);
