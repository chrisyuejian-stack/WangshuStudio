"""Notion 总控台客户端与数据库 ID 加载助手"""
import json
import os
from pathlib import Path
from dotenv import load_dotenv
from notion_client import Client

BASE_DIR = Path(__file__).resolve().parent.parent
load_dotenv(BASE_DIR / ".env")


def get_notion_client() -> Client:
    token = os.getenv("NOTION_TOKEN", "").strip()
    if not token:
        raise RuntimeError("请先在 .env 中配置 NOTION_TOKEN")
    return Client(auth=token)


def load_db_ids() -> dict:
    cfg = BASE_DIR / "config" / "notion_ids.json"
    if not cfg.exists():
        raise RuntimeError("尚未生成 config/notion_ids.json，请先运行 python scripts/sync_from_notion.py")
    return json.loads(cfg.read_text(encoding="utf-8"))


def log_asset_to_notion(title: str, r2_url: str, asset_type: str = "AI视频片段", model_name: str = "", prompt_snapshot: str = "") -> dict:
    notion = get_notion_client()
    ids = load_db_ids()
    props = {
        "素材名称": {"title": [{"text": {"content": title}}]},
        "资产类型": {"select": {"name": asset_type}},
        "审核状态": {"select": {"name": "待筛选"}},
        "R2源文件URL": {"url": r2_url},
    }
    if model_name:
        props["生成模型"] = {"rich_text": [{"text": {"content": model_name}}]}
    if prompt_snapshot:
        props["提示词快照"] = {"rich_text": [{"text": {"content": prompt_snapshot[:1900]}}]}
    page = notion.pages.create(parent={"data_source_id": ids["asset_ds_id"]}, properties=props)
    return {"id": page["id"], "url": page.get("url", "")}
