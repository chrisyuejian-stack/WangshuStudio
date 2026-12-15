"""常开 Mac 批量生成的连续性母板一键推送至 Cloudflare PWA 审片台 (/api/ingest)
用法：
  .venv/bin/python scripts/push_to_studio_pwa.py \
      --manifest cache/video_keyframes/B02-B2_v3_master/continuity_master_manifest.json \
      --studio-url https://wangshu-continuity-studio.pages.dev \
      --username chris --password YOUR_PASSWORD
"""
import argparse
import json
import os
from pathlib import Path
import requests
from dotenv import load_dotenv

BASE_DIR = Path(__file__).resolve().parent.parent
load_dotenv(BASE_DIR / ".env")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--manifest", default="cache/video_keyframes/B02-B2_v3_master/continuity_master_manifest.json")
    ap.add_argument("--project-id", default="B02-B2_v3")
    ap.add_argument("--project-title", default="单时空微电影《门开之前 / За секунду до выхода》")
    ap.add_argument("--model-id", default="EU-03")
    ap.add_argument("--studio-url", default=os.getenv("STUDIO_PWA_URL", ""))
    ap.add_argument("--username", default=os.getenv("STUDIO_USERNAME", "chris"))
    ap.add_argument("--password", default=os.getenv("STUDIO_PASSWORD", "wangshu2026"))
    args = ap.parse_args()

    if not args.studio_url:
        raise SystemExit("请通过 --studio-url 或在 .env 中设置 STUDIO_PWA_URL 指定 Cloudflare Pages 地址")

    base = args.studio_url.rstrip("/")
    login_resp = requests.post(
        f"{base}/api/auth/login",
        json={"username": args.username, "password": args.password},
        timeout=20,
    )
    login_resp.raise_for_status()
    token = login_resp.json()["token"]

    m_path = (BASE_DIR / args.manifest).resolve() if not Path(args.manifest).is_absolute() else Path(args.manifest)
    manifest = json.loads(m_path.read_text(encoding="utf-8"))

    models_reg_path = BASE_DIR / "config/models_registry.json"
    model_name, model_ref = args.model_id, ""
    if models_reg_path.exists():
        m_reg = json.loads(models_reg_path.read_text(encoding="utf-8"))
        if args.model_id in m_reg:
            model_name = m_reg[args.model_id].get("title", args.model_id)
            angles = m_reg[args.model_id].get("angles", {})
            model_ref = (angles.get("02_3quarter_left") or angles.get("01_front") or angles.get("00_master") or {}).get("r2_url", "")

    shots, variants = [], []
    for idx, p in enumerate(manifest.get("panels", []), 1):
        shot_code = p["id"]
        shot_id = f"{args.project_id}_{shot_code}"
        shots.append({
            "id": shot_id,
            "project_id": args.project_id,
            "code": shot_code,
            "sort_order": p.get("order", idx),
            "title": p.get("title", shot_code),
            "lip_state": p.get("lip_state", ""),
            "default_motion_prompt": p.get("motion_prompt", ""),
            "edit_duration": float(p.get("edit_duration", 3.2)),
        })
        variants.append({
            "id": f"var_{args.project_id}_{shot_code}_v{p.get('version', 1)}",
            "project_id": args.project_id,
            "shot_id": shot_id,
            "shot_code": shot_code,
            "version": int(p.get("version", 1)),
            "parent_variant_id": p.get("parent_variant_id", ""),
            "r2_url": p["r2_url"],
            "prompt": p.get("prompt", ""),
            "tweak_note": p.get("tweak_note", "常开 Mac 批量推入"),
            "engine": "fal-ai/flux-pro/kontext",
            "status": p.get("status", "candidate"),
        })

    payload = {
        "project": {
            "id": args.project_id,
            "code": args.project_id,
            "title": args.project_title,
            "model_id": args.model_id,
            "model_name": model_name,
            "model_ref_url": model_ref,
            "status": "AI执行中",
            "sheet_r2_url": manifest.get("sheet_r2_url", ""),
        },
        "shots": shots,
        "variants": variants,
    }
    ing_resp = requests.post(
        f"{base}/api/ingest",
        headers={"Authorization": f"Bearer {token}"},
        json=payload,
        timeout=30,
    )
    ing_resp.raise_for_status()
    print("[PWA Ingest OK]", ing_resp.json())


if __name__ == "__main__":
    main()
