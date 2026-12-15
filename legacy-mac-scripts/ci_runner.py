"""Notion PR 自动 CI 质检器（品牌禁词 + 否定语境豁免 + 淘汰模特拦截 + 内容完整性校验）"""
import argparse
from datetime import datetime
from notion_sync import get_notion_client, load_db_ids

FORBIDDEN_WORDS = ["古装", "汉服", "发冠", "花钿", "影楼", "红灯笼", "亚克力", "未定稿纸盒", "100%不掉色", "治疗唇炎"]
NEGATION_PREFIXES = ["不使用", "不靠", "严禁", "无", "拒绝", "禁止", "非", "而非", "不要", "避免", "未出现"]
ELIMINATED_MODELS = ["EU-02", "AS-01", "AS-02"]


def extract_page_text(notion, page_id: str) -> str:
    blocks = notion.blocks.children.list(block_id=page_id).get("results", [])
    chunks = []
    for b in blocks:
        btype = b.get("type", "")
        if btype == "to_do":
            continue  # skip self-check boilerplate checklist
        if btype == "table":
            rows = notion.blocks.children.list(block_id=b["id"]).get("results", [])
            for r in rows:
                for cell in r.get("table_row", {}).get("cells", []):
                    chunks.append("".join(t.get("plain_text", "") for t in cell))
        else:
            rt = b.get(btype, {}).get("rich_text", [])
            txt = "".join(t.get("plain_text", "") for t in rt)
            if "自检清单" in txt:
                break
            chunks.append(txt)
    return "\n".join(chunks)


def has_unnegated_term(text: str, term: str) -> bool:
    idx = 0
    while True:
        pos = text.find(term, idx)
        if pos == -1:
            return False
        ctx = text[max(0, pos - 12):pos]
        if not any(neg in ctx for neg in NEGATION_PREFIXES):
            return True
        idx = pos + len(term)


def run_ci():
    notion = get_notion_client()
    ids = load_db_ids()
    pages = notion.data_sources.query(data_source_id=ids["script_ds_id"]).get("results", [])
    now_str = datetime.now().strftime("%Y-%m-%d %H:%M")

    for p in pages:
        props = p.get("properties", {})
        st = (props.get("制作状态", {}).get("select") or {}).get("name", "")
        if st != "PR待审":
            continue
        title = ""
        for v in props.values():
            if v.get("type") == "title":
                title = "".join(x.get("plain_text", "") for x in v.get("title", []))
        body = extract_page_text(notion, p["id"])
        issues = []
        if len(body.strip()) < 30:
            issues.append("正文分镜不足30字")
        for w in FORBIDDEN_WORDS:
            if has_unnegated_term(title + "\n" + body, w):
                issues.append(f"命中品牌禁词「{w}」")
        for em in ELIMINATED_MODELS:
            if has_unnegated_term(title + "\n" + body, em):
                issues.append(f"误用已淘汰模特「{em}」")

        if issues:
            msg = f"❌ CI FAIL ({now_str}): " + "；".join(issues)
            notion.pages.update(
                page_id=p["id"],
                properties={
                    "CI质检结果": {"rich_text": [{"text": {"content": msg}}]},
                    "制作状态": {"select": {"name": "需修改（CI/评审打回）"}},
                },
            )
        else:
            msg = f"✅ CI PASS ({now_str})"
            notion.pages.update(
                page_id=p["id"],
                properties={"CI质检结果": {"rich_text": [{"text": {"content": msg}}]}},
            )
        print(f"[{st}] {title} -> {msg}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--check", action="store_true")
    parser.parse_args()
    run_ci()
