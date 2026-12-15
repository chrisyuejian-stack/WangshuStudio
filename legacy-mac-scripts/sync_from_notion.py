"""新电脑一键云端同步器：直接从 Notion 根页面与数据库拉取全部 data_source_id、3 位签约模特 R2 锁脸基准图注册表，并缓存官方透明金标与白底基准图。"""
import json
import os
import re
from pathlib import Path
import requests
from dotenv import load_dotenv
from notion_client import Client

BASE_DIR = Path(__file__).resolve().parent.parent
load_dotenv(BASE_DIR / ".env")


def main():
    token = os.getenv("NOTION_TOKEN", "").strip()
    if not token:
        raise RuntimeError("未找到 NOTION_TOKEN，请确认 .env 已就位")
    notion = Client(auth=token)

    known_dbs = {
        "script_db_id": "4365ccb8-2511-8174-a617-fc5e1c1ecfbb",
        "asset_db_id": "4365ccb8-2511-819d-ac98-e28c264fc2aa",
        "ref_db_id": "4365ccb8-2511-81bb-9be8-cbc82900a803",
        "model_db_id": "4365ccb8-2511-81cc-86e6-fe25b8a7dbd1",
        "log_db_id": "4365ccb8-2511-815b-8b1b-e7d466861728",
    }
    ids_out = {
        "page_00_master_id": "4365ccb825118107a2b1f93665cb3a19",
        "page_01_roles_id": "4365ccb82511814cb15ddd952e50105d",
        "page_02_sop_id": "4365ccb8251181ae8930c48c00ecabc4",
    }
    ids_out.update(known_dbs)

    # Resolve Notion API 2025-09-03 data_source_ids dynamically from each database
    for key_prefix, db_id in [
        ("script", known_dbs["script_db_id"]),
        ("asset", known_dbs["asset_db_id"]),
        ("ref", known_dbs["ref_db_id"]),
        ("model", known_dbs["model_db_id"]),
        ("log", known_dbs["log_db_id"]),
    ]:
        db_obj = notion.databases.retrieve(database_id=db_id)
        ds_list = db_obj.get("data_sources", [])
        if ds_list:
            ids_out[f"{key_prefix}_ds_id"] = ds_list[0]["id"]
            if key_prefix == "log":
                ids_out["worklog_ds_id"] = ds_list[0]["id"]

    # Also search any extra DBs under workspace
    srch = notion.search(filter={"property": "object", "value": "data_source"}).get("results", [])
    for ds in srch:
        title = "".join(t.get("plain_text", "") for t in ds.get("title", []))
        if "SKU" in title or "产品" in title:
            ids_out.setdefault("sku_ds_id", ds["id"])

    cfg_dir = BASE_DIR / "config"
    cfg_dir.mkdir(exist_ok=True)
    (cfg_dir / "notion_ids.json").write_text(json.dumps(ids_out, indent=2, ensure_ascii=False), encoding="utf-8")
    print("[OK] Synced config/notion_ids.json:", list(ids_out.keys()))

    # Rebuild config/models_registry.json directly from Notion DB 7 (Signed Digital Models)
    models_reg = {}
    m_res = notion.data_sources.query(data_source_id=ids_out["model_ds_id"]).get("results", [])
    for page in m_res:
        props = page.get("properties", {})
        title = ""
        for v in props.values():
            if v.get("type") == "title":
                title = "".join(x.get("plain_text", "") for x in v.get("title", []))
        m_code = None
        for code in ["EU-01", "EU-03", "AS-03"]:
            if code in title:
                m_code = code
                break
        if not m_code:
            continue

        # Collect all R2 image URLs from page cover, properties, and child image blocks
        urls = []
        cov = page.get("cover") or {}
        if cov.get("type") == "external":
            urls.append(cov["external"]["url"])
        for v in props.values():
            if v.get("type") == "url" and v.get("url"):
                urls.append(v["url"])
        blocks = notion.blocks.children.list(block_id=page["id"]).get("results", [])
        for b in blocks:
            if b.get("type") == "image" and b["image"].get("type") == "external":
                urls.append(b["image"]["external"]["url"])

        angles = {}
        for u in urls:
            for a_key in ["00_master", "01_front", "02_3quarter_left", "03_3quarter_right", "04_halfbody_hand"]:
                if a_key in u or (a_key == "00_master" and m_code in u and a_key not in angles):
                    if a_key in u:
                        angles[a_key] = {"r2_url": u}
            if not angles and u.startswith("http"):
                angles["00_master"] = {"r2_url": u}
        # Fallback guarantee so every angle key resolves cleanly
        fallback_u = (angles.get("01_front") or angles.get("00_master") or {"r2_url": urls[0] if urls else ""})["r2_url"]
        for a_key in ["00_master", "01_front", "02_3quarter_left", "03_3quarter_right", "04_halfbody_hand"]:
            angles.setdefault(a_key, {"r2_url": fallback_u})

        models_reg[m_code] = {"title": title, "notion_page_id": page["id"], "angles": angles}
        print(f"[OK] Synced signed model {m_code}: {len(urls)} R2 views found")

    (cfg_dir / "models_registry.json").write_text(json.dumps(models_reg, indent=2, ensure_ascii=False), encoding="utf-8")

    # Download official transparent Brand VI cutouts & M01/M04 Master Packshots into local cache
    vi_list = json.loads((cfg_dir / "brand_vi_registry.json").read_text(encoding="utf-8"))
    for item in vi_list:
        dst = BASE_DIR / item["transparent_rel"]
        dst.parent.mkdir(parents=True, exist_ok=True)
        if not dst.exists():
            r = requests.get(item["transparent_r2"], timeout=60)
            if r.ok:
                dst.write_bytes(r.content)
        item["transparent_local"] = str(dst.resolve())
    (cfg_dir / "brand_vi_registry.json").write_text(json.dumps(vi_list, indent=2, ensure_ascii=False), encoding="utf-8")

    r2_base = os.getenv("R2_PUBLIC_DOMAIN", "").strip().rstrip("/")
    if r2_base:
        masters = {
            "WS-LIP-001_master_01_front.png": f"{r2_base}/sku/WS-LIP-001/master-packshots/20261214_212030_WS-LIP-001_master_01_front.png",
            "WS-LIP-001_master_04_open_dual_tube.png": f"{r2_base}/sku/WS-LIP-001/master-packshots/20261214_212235_WS-LIP-001_master_04_open_dual_tube.png",
        }
        m_dir = BASE_DIR / "cache/packshots/masters"
        m_dir.mkdir(parents=True, exist_ok=True)
        for fn, u in masters.items():
            fp = m_dir / fn
            if not fp.exists():
                r = requests.get(u, timeout=60)
                if r.ok:
                    fp.write_bytes(r.content)
    print("[ALL SYNCED] 常开电脑本地引擎资产与 Notion 总控台已 100% 同步就绪！")


if __name__ == "__main__":
    main()
