"""B02-B2_v3《门开之前》(SOP v3.1) Step 2：
更新 Notion 状态为「已合并-待执行 → AI执行中」，并采用树状锚定法（M-A 衍生 M-B/M-C/M-D）生成 2×2 同场景同哑光黑丝绒连续性视觉母板（含素唇→经典缎光正红对照）与交互审片台 HTML。"""
import base64
import io
import json
import sys
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path
import requests
from dotenv import load_dotenv
from PIL import Image, ImageDraw
import fal_client

BASE_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(BASE_DIR / "scripts"))
load_dotenv(BASE_DIR / ".env")

from r2_client import upload_file
from notion_sync import get_notion_client, load_db_ids

notion = get_notion_client()
db_ids = load_db_ids()
asset_ds_id = db_ids["asset_ds_id"]
pr_page_id = "4375ccb8-2511-8180-b120-d0a52c1dfeab"

notion.pages.update(page_id=pr_page_id, properties={"制作状态": {"select": {"name": "已合并-待执行"}}})
notion.pages.update(page_id=pr_page_id, properties={"制作状态": {"select": {"name": "AI执行中"}}})
print("[Notion] B02-B2_v3 updated to AI执行中")

out_dir = BASE_DIR / "cache/video_keyframes/B02-B2_v3_master"
out_dir.mkdir(parents=True, exist_ok=True)

models_reg = json.loads((BASE_DIR / "config/models_registry.json").read_text(encoding="utf-8"))
eu03 = models_reg["EU-03"]
EU03_30 = eu03["angles"]["02_3quarter_left"]["r2_url"]

CINEMA_STYLE = (
    "Smooth, gently rounded natural chin with NO chin cleft and NO chin dimple. "
    "Authentic candid European arthouse cinema film still, caught mid-breath with completely natural relaxed posture "
    "and zero commercial posing. Shot on ARRI Alexa Mini LF Cooke Anamorphic/i 35mm lens, warm 3200K tungsten wall-sconce "
    "sculpted lighting with deep velvety shadows, subtle 35mm film grain, authentic natural skin pores, no text, no watermark."
)

prompt_ma = (
    "9:16 vertical European cinema medium-close film still inside an intimate, dimly lit luxury theater powder vestibule "
    "with warm honed travertine stone walls, a minimalist frameless vanity mirror on the right edge catching warm 3200K golden "
    "sconce light, and a heavy dark walnut door in the background left with a thin sliver of warm golden foyer light glowing "
    "through the door seam. The young Eastern European woman from image 1 (EU-03 Mila, sleek honey-brown straight hair resting "
    "naturally over her shoulders, blue-grey eyes) wears a chic minimalist tailored MATTE-BLACK VELVET blazer dress with an "
    "elegant V-neckline revealing her collarbone. CRITICAL MAKEUP STATE: completely natural BARE SOFT-NUDE LIPS with zero red "
    "lipstick yet. Caught mid-moment taking a quiet, grounding deep breath before stepping out, eyelids softly lowered glancing "
    "down toward the travertine counter edge, shoulders gently relaxing. " + CINEMA_STYLE
)

print("[Step 2A] Generating Anchor M-A...")
res_ma = fal_client.subscribe("fal-ai/flux-pro/kontext", arguments={"prompt": prompt_ma, "image_url": EU03_30, "aspect_ratio": "9:16", "output_format": "png", "safety_tolerance": "5"})
ma_path = out_dir / "B02-B2_v3_MA_vestibule_bare_lips.png"
ma_path.write_bytes(requests.get(res_ma["images"][0]["url"], timeout=120).content)
ma_r2 = upload_file(str(ma_path), category="drafts/continuity_masters/B02-B2_v3")

DERIVED = [
    {
        "id": "M-B",
        "order": 2,
        "filename": "B02-B2_v3_MB_100mm_macro_bare_lips.png",
        "title": "母板 B (镜3A锚点) · 100mm 鼻下极微距 · 严格素唇微张（待压唇上色基准）",
        "lip_state": "素唇（涂前）",
        "prompt": (
            "Zoom into an extreme intimate 100mm macro cinema close-up of the EXACT woman, warm 3200K travertine vestibule lighting, "
            "and matte-black velvet V-neck collar from the reference image — framing ONLY from the tip of her nose down to her smooth, "
            "gently rounded natural chin (eyes out of frame above, NO chin cleft, NO chin dimple) and the top edge of her matte-black "
            "velvet lapel below. Her natural BARE SOFT-NUDE LIPS (zero red lipstick, authentic delicate natural lip texture) are parted "
            "by just 2 millimeters in a quiet, relaxed breath, bathed in warm golden side-rim light against deep velvet shadow. "
            "Shot on ARRI Alexa Mini LF 100mm macro cinema lens, shallow depth of field, subtle 35mm film grain, no text."
        ),
    },
    {
        "id": "M-C",
        "order": 3,
        "filename": "B02-B2_v3_MC_50mm_mirror_red_lips.png",
        "title": "母板 C (镜3B锚点) · 50mm 镜前特写 · 经典缎光正红唇刚抿匀 + 眼神定场",
        "lip_state": "经典缎光正红（涂后）",
        "prompt": (
            "50mm intimate cinema close-up of the EXACT woman (EU-03 Mila, sleek honey-brown straight hair, smooth gently rounded "
            "natural chin with NO chin cleft), wearing the EXACT same tailored MATTE-BLACK VELVET V-neck blazer dress inside the "
            "EXACT same warm 3200K travertine vestibule from the reference image. Now her lips are freshly coated in rich, luminous "
            "CLASSIC SATIN TRUE-RED lipstick — caught in the natural split-second just after gently pressing her lips together, "
            "her ring fingertip resting feather-light near the lower corner of her mouth as her calm blue-grey eyes lift to meet "
            "her own reflection with quiet, unforced poise (NO stiff commercial smile, completely natural cinema expression). "
            "Warm 3200K golden light contrasting rich crimson satin lips against matte-black velvet, subtle film grain, no text."
        ),
    },
    {
        "id": "M-D",
        "order": 4,
        "filename": "B02-B2_v3_MD_35mm_door_exit_red_lips.png",
        "title": "母板 D (镜4锚点) · 35mm 推门而出 · 同款黑丝绒 + 正红唇步入金色大厅散景",
        "lip_state": "经典缎光正红（涂后）",
        "prompt": (
            "35mm handheld-style European cinema medium tracking shot of the EXACT woman from the reference image (EU-03 Mila, "
            "sleek honey-brown straight hair, smooth rounded natural chin with NO chin cleft), wearing the EXACT same tailored "
            "MATTE-BLACK VELVET V-neck blazer dress and rich CLASSIC SATIN TRUE-RED lipstick. She pushes open the heavy dark walnut "
            "vestibule door from the reference image and steps smoothly forward across the threshold out of the dim travertine vestibule "
            "into the warm, softly defocused golden chandelier bokeh of an evening theater grand foyer. A gentle draft stirs a few "
            "loose honey-brown hair strands across her cheek as she glances three-quarters forward with an understated, effortless "
            "hint of a poised smile (NOT looking at the camera). Subtle 35mm film grain, natural motion feel, no text."
        ),
    },
]


def run_d(s):
    res = fal_client.subscribe("fal-ai/flux-pro/kontext", arguments={"prompt": s["prompt"], "image_url": ma_r2["url"], "aspect_ratio": "9:16", "output_format": "png", "safety_tolerance": "5"})
    lp = out_dir / s["filename"]
    lp.write_bytes(requests.get(res["images"][0]["url"], timeout=120).content)
    r2 = upload_file(str(lp), category="drafts/continuity_masters/B02-B2_v3")
    return {"id": s["id"], "order": s["order"], "title": s["title"], "lip_state": s["lip_state"], "local_path": str(lp), "r2_url": r2["url"], "prompt": s["prompt"]}


panels = [{"id": "M-A", "order": 1, "title": "母板 A (镜1锚点) · 35mm 洞石前厅起势 · 哑光黑丝绒 + 严格素唇深呼吸", "lip_state": "素唇（涂前）", "local_path": str(ma_path), "r2_url": ma_r2["url"], "prompt": prompt_ma}]
with ThreadPoolExecutor(max_workers=3) as ex:
    for f in as_completed([ex.submit(run_d, s) for s in DERIVED]):
        panels.append(f.result())
panels.sort(key=lambda x: x["order"])

cw, ch = 450, 800
grid_im = Image.new("RGB", (2 * cw + 30, 2 * ch + 90), (20, 18, 16))
draw = ImageDraw.Draw(grid_im)
for idx, p in enumerate(panels):
    im = Image.open(p["local_path"]).convert("RGB")
    im.thumbnail((cw - 10, ch - 30))
    col, row = idx % 2, idx // 2
    grid_im.paste(im, (10 + col * (cw + 10) + (cw - im.width) // 2, 44 + row * (ch + 16) + 24))
    draw.text((18 + col * (cw + 10), 48 + row * (ch + 16)), f"{p['id']} | {p['lip_state']}", fill=(248, 242, 232))

sheet_path = out_dir / "B02-B2_v3_continuity_master_2x2.jpg"
grid_im.save(sheet_path, quality=92)
sheet_r2 = upload_file(str(sheet_path), category="drafts/continuity_masters/B02-B2_v3")

notion.pages.create(
    parent={"data_source_id": asset_ds_id},
    cover={"type": "external", "external": {"url": sheet_r2["url"]}},
    properties={
        "素材名称": {"title": [{"text": {"content": "B02-B2_v3_2x2连续性视觉母板 · EU-03 Mila《门开之前》"}}]},
        "资产类型": {"select": {"name": "视频首帧"}},
        "审核状态": {"select": {"name": "待筛选"}},
        "R2源文件URL": {"url": sheet_r2["url"]},
        "生成模型": {"rich_text": [{"text": {"content": "Master-Chained Flux Kontext (SOP v3.1 Step 2)"}}]},
    },
)
notion.blocks.children.append(
    block_id=pr_page_id,
    children=[
        {"object": "block", "type": "divider", "divider": {}},
        {"object": "block", "type": "heading_3", "heading_3": {"rich_text": [{"type": "text", "text": {"content": "🎨 Step 2 · 2×2 四维连续性视觉母板（待主理人审定）"}}]}},
        {"object": "block", "type": "image", "image": {"type": "external", "external": {"url": sheet_r2["url"]}}},
    ],
)

cards = []
for p in panels:
    im = Image.open(p["local_path"]).convert("RGB")
    im.thumbnail((640, 1138))
    buf = io.BytesIO()
    im.save(buf, format="JPEG", quality=88)
    cards.append({"id": p["id"], "title": p["title"], "lip_state": p["lip_state"], "r2_url": p["r2_url"], "thumb": "data:image/jpeg;base64," + base64.b64encode(buf.getvalue()).decode("ascii")})

(out_dir / "continuity_master_manifest.json").write_text(json.dumps({"sheet_r2_url": sheet_r2["url"], "panels": panels}, indent=2, ensure_ascii=False), encoding="utf-8")
(out_dir / "B02-B2_v3_step2_master_gallery.html").write_text(
    "<!DOCTYPE html><html><head><meta charset='utf-8'><title>B02-B2_v3 2x2 Continuity Master</title>"
    "<style>body{margin:0;background:#151311;color:#F6F1E9;font-family:-apple-system,sans-serif;padding:20px}"
    ".g{display:grid;grid-template-columns:repeat(2,minmax(220px,380px));gap:18px;justify-content:center}"
    ".c{background:#201D1A;border:1px solid #3A342E;border-radius:12px;overflow:hidden}"
    ".c img{width:100%;aspect-ratio:9/16;object-fit:cover;display:block}"
    ".b{padding:10px 12px;font-size:13px;line-height:1.45}a{color:#DEBA76;font-size:12px;text-decoration:none}</style></head><body>"
    "<h2 style='text-align:center;font-size:18px;margin:0 0 16px'>B02-B2_v3《门开之前》· 2×2 四维连续性视觉母板（黑丝绒 · 素唇→缎光正红）</h2>"
    "<div class='g' id='g'></div><script>const D=" + json.dumps(cards, ensure_ascii=False) + ";"
    "D.forEach(i=>{const e=document.createElement('div');e.className='c';"
    "e.innerHTML=`<img src='${i.thumb}'/><div class='b'><b>${i.id} · ${i.lip_state}</b><div style='margin:4px 0'>${i.title}</div><a href='${i.r2_url}' target='_blank'>R2 无损原图 ↗</a></div>`;"
    "document.getElementById('g').appendChild(e);});</script></body></html>",
    encoding="utf-8",
)
print("STEP 2 COMPLETE ->", sheet_r2["url"])
