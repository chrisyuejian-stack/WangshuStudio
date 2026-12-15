-- =============================================================================
-- 望舒 (WangShu) Creative OS v3.4 — 节点画布边级子图配置迁移
-- 为 canvas_edges 增加 config_json，用于持久化每条参考连线勾选的具体多视角子图 (selected_urls)
-- =============================================================================

ALTER TABLE canvas_edges ADD COLUMN config_json TEXT DEFAULT '{}';
