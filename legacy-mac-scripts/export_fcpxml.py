"""望舒商用视频 SOP v3.1 · Final Cut Pro 原生多轨工程导出引擎 (.fcpxml v1.10)
支持：4-6s 完整前后余量 Handles（默认预裁前 0.45s 解冻帧）、原生 <audition> 试演集、可双击改字的 FCP Basic Title 俄语字幕层、透明 WANGSHU 金标层及 music/effects 音频角色分轨。"""
import argparse
import html
import json
import shutil
from pathlib import Path


def sec_to_fcp_time(seconds: float, fps: int = 24) -> str:
    frames = int(round(seconds * fps))
    return "0s" if frames == 0 else f"{frames * 100}/{fps * 100}s"


def build_fcpxml_package(config_path: str, output_dir: str) -> Path:
    cfg = json.loads(Path(config_path).read_text(encoding="utf-8"))
    pkg_dir = Path(output_dir).resolve()
    media_dir = pkg_dir / "media"
    media_dir.mkdir(parents=True, exist_ok=True)
    project_name = cfg.get("project_name", "WangShu_Commercial_Edit")
    fps = int(cfg.get("fps", 24))

    resources_xml = [
        f'    <format id="r_fmt" name="FFVideoFormatRateUndefined" frameDuration="100/{fps*100}s" width="1080" height="1920" colorSpace="1-1-1 (Rec. 709)"/>',
        '    <effect id="r_title" name="Basic Title" uid=".../Titles.localized/Bumper:Opener.localized/Basic Title.localized/Basic Title.moti"/>',
    ]
    asset_counter = 1
    path_to_rid = {}

    def register_asset(src_path_str: str, full_dur_sec: float, has_video: int = 1, has_audio: int = 0) -> str:
        nonlocal asset_counter
        src = Path(src_path_str).resolve()
        if str(src) in path_to_rid:
            return path_to_rid[str(src)]
        dst = media_dir / src.name
        if not dst.exists() or dst.stat().st_size != src.stat().st_size:
            shutil.copy2(src, dst)
        rid = f"r_a{asset_counter}"
        asset_counter += 1
        fmt_attr = ' format="r_fmt"' if has_video else ""
        resources_xml.append(
            f'    <asset id="{rid}" name="{html.escape(dst.stem)}" start="0s" duration="{sec_to_fcp_time(full_dur_sec, fps)}" '
            f'hasVideo="{has_video}" hasAudio="{has_audio}"{fmt_attr}><media-rep kind="original-media" src="{html.escape(dst.as_uri())}"/></asset>'
        )
        path_to_rid[str(src)] = rid
        return rid

    spine_items, timeline_cursor = [], 0.0
    for idx, shot in enumerate(cfg["shots"]):
        edit_dur = float(shot["edit_duration"])
        trim_in = float(shot.get("trim_in", 0.45))
        takes = shot["takes"]
        offset_str, edit_dur_str = sec_to_fcp_time(timeline_cursor, fps), sec_to_fcp_time(edit_dur, fps)

        if len(takes) == 1 or idx == 0:
            tk = takes[0]
            rid = register_asset(tk["path"], float(tk.get("source_duration", 4.0)), 1, 0)
            spine_items.append({
                "open": f'            <asset-clip name="{html.escape(tk["name"])}" ref="{rid}" offset="{offset_str}" start="{sec_to_fcp_time(trim_in, fps)}" duration="{edit_dur_str}" format="r_fmt">',
                "close": "            </asset-clip>",
                "start": trim_in,
            })
        else:
            aud = [f'            <audition offset="{offset_str}">']
            for tk in takes:
                tk_in = float(tk.get("trim_in", trim_in))
                rid = register_asset(tk["path"], float(tk.get("source_duration", 4.0)), 1, 0)
                aud.append(f'              <asset-clip name="{html.escape(tk["name"])}" ref="{rid}" start="{sec_to_fcp_time(tk_in, fps)}" duration="{edit_dur_str}" format="r_fmt"/>')
            aud.append("            </audition>")
            spine_items.append({"open": "\\n".join(aud), "close": "", "start": 0.0})
        timeline_cursor += edit_dur

    anchor_start, total_dur = spine_items[0]["start"], timeline_cursor
    connected = []
    if cfg.get("bgm"):
        bgm = cfg["bgm"]
        brid = register_asset(bgm["path"], float(bgm.get("source_duration", 16.0)), 0, 1)
        connected.append(f'              <asset-clip name="{html.escape(bgm.get("name", "BGM"))}" lane="-2" offset="{sec_to_fcp_time(anchor_start, fps)}" ref="{brid}" start="0s" duration="{sec_to_fcp_time(total_dur, fps)}" audioRole="music"/>')
    for sfx in cfg.get("sfx", []):
        srid = register_asset(sfx["path"], float(sfx.get("source_duration", 2.0)), 0, 1)
        connected.append(f'              <asset-clip name="{html.escape(sfx["name"])}" lane="-1" offset="{sec_to_fcp_time(anchor_start + float(sfx["at"]), fps)}" ref="{srid}" start="0s" duration="{sec_to_fcp_time(float(sfx["duration"]), fps)}" audioRole="effects"/>')
    for iv, vi in enumerate(cfg.get("vi_layers", [])):
        vrid = register_asset(vi["path"], 15.0, 1, 0)
        sc, py = float(vi.get("scale", 0.35)), float(vi.get("pos_y", 32.0))
        connected.append(f'              <video name="{html.escape(vi["name"])}" lane="{2+iv}" offset="{sec_to_fcp_time(anchor_start + float(vi["at"]), fps)}" ref="{vrid}" start="0s" duration="{sec_to_fcp_time(float(vi["duration"]), fps)}"><adjust-transform position="0 {py}" scale="{sc} {sc}"/></video>')
    for it, sub in enumerate(cfg.get("subtitles", []), 1):
        ts_id = f"ts_{it}"
        connected.append(
            f'              <title name="RU_Sub_{it}" lane="1" offset="{sec_to_fcp_time(anchor_start + float(sub["start"]), fps)}" ref="r_title" duration="{sec_to_fcp_time(float(sub["end"]) - float(sub["start"]), fps)}" start="3600s">'
            f'<adjust-transform position="0 -38"/><text><text-style ref="{ts_id}">{html.escape(sub["text"])}</text-style></text>'
            f'<text-style-def id="{ts_id}"><text-style font="Georgia" fontSize="42" fontColor="0.98 0.96 0.93 1" alignment="center"/></text-style-def></title>'
        )

    blocks = []
    for i, sp in enumerate(spine_items):
        if i == 0 and connected:
            blocks.extend([sp["open"], *connected, sp["close"]])
        else:
            blocks.append(f'{sp["open"]}\\n{sp["close"]}' if sp["close"] else sp["open"])

    xml = (
        '<?xml version="1.0" encoding="UTF-8"?>\\n<!DOCTYPE fcpxml>\\n<fcpxml version="1.10">\\n  <resources>\\n'
        + "\\n".join(resources_xml)
        + f'\\n  </resources>\\n  <library>\\n    <event name="{html.escape(project_name)}">\\n      <project name="{html.escape(project_name)}">\\n'
        + f'        <sequence format="r_fmt" duration="{sec_to_fcp_time(total_dur, fps)}" tcStart="0s" tcFormat="NDF" audioLayout="stereo" audioRate="48k">\\n          <spine>\\n'
        + "\\n".join(blocks)
        + '\\n          </spine>\\n        </sequence>\\n      </project>\\n    </event>\\n  </library>\\n</fcpxml>\\n'
    )
    out_file = pkg_dir / f"{project_name}.fcpxml"
    out_file.write_text(xml, encoding="utf-8")
    print(f"[FCPXML Exported] {out_file}")
    return out_file


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--config", required=True)
    ap.add_argument("--out-dir", required=True)
    a = ap.parse_args()
    build_fcpxml_package(a.config, a.out_dir)
