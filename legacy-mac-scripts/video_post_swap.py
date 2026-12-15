"""望舒商用视频 SOP v3.1 · 后期 AI 换产品与真品实拍换电影场景脚本（Runway Aleph 2.0 官方 SDK + fal.ai）"""
import argparse
import os
from datetime import datetime
from pathlib import Path
import requests
from dotenv import load_dotenv

BASE_DIR = Path(__file__).resolve().parent.parent
OUT_DIR = BASE_DIR / "cache/generated_videos/swapped"
OUT_DIR.mkdir(parents=True, exist_ok=True)
load_dotenv(BASE_DIR / ".env")

from r2_client import upload_file
from notion_sync import log_asset_to_notion


def swap_with_runway_aleph(video_url: str, prompt: str, keyframe_url: str = "", seconds: float = 0.0, title: str = "", sync_notion: bool = False) -> dict:
    from runwayml import RunwayML

    rw = RunwayML()
    kwargs = {"model": "aleph2", "video_uri": video_url, "prompt_text": prompt}
    if keyframe_url:
        kwargs["keyframes"] = [{"uri": keyframe_url, "seconds": seconds}]
    task = rw.video_to_video.create(**kwargs).wait_for_task_output()
    out_url = task.output[0]

    fname = f"aleph2_{datetime.now().strftime('%Y%m%d_%H%M%S')}.mp4"
    local_path = OUT_DIR / fname
    local_path.write_bytes(requests.get(out_url, timeout=240).content)
    r2_info = upload_file(str(local_path), category="drafts/videos/aleph2")
    notion_info = log_asset_to_notion(title or fname, r2_info["url"], "AI视频片段", "Runway Aleph 2.0", prompt) if sync_notion else None
    return {"local_path": str(local_path), "r2": r2_info, "notion": notion_info}


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--video-url", required=True)
    ap.add_argument("--prompt", required=True)
    ap.add_argument("--keyframe-url", default="")
    ap.add_argument("--seconds", type=float, default=0.0)
    ap.add_argument("--title", default="")
    ap.add_argument("--sync-notion", action="store_true")
    a = ap.parse_args()
    res = swap_with_runway_aleph(a.video_url, a.prompt, a.keyframe_url, a.seconds, a.title, a.sync_notion)
    print(res)
