#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

ENV_FILE="${1:-../.env}"
if [ ! -f "$ENV_FILE" ]; then
  echo "未找到 $ENV_FILE，请传入 .env 路径：bash sync_secrets_from_mac.sh /path/to/.env"
  exit 1
fi

if [ -z "${CLOUDFLARE_API_TOKEN:-}" ]; then
  echo "请先导出 CLOUDFLARE_API_TOKEN，例如："
  echo "  export CLOUDFLARE_API_TOKEN='你的Cloudflare_Token'"
  exit 1
fi

ACCOUNT_ID="a9d8fe2813029e34c9a30534a1d05551"
PROJECT_NAME="wangshu-continuity-studio"

python3 - "$ENV_FILE" "$ACCOUNT_ID" "$PROJECT_NAME" << 'PY'
import json
import os
import sys
import urllib.request
from pathlib import Path

env_path, aid, proj = Path(sys.argv[1]), sys.argv[2], sys.argv[3]
token = os.environ["CLOUDFLARE_API_TOKEN"].strip()

kv = {}
for line in env_path.read_text(encoding="utf-8").splitlines():
    s = line.strip()
    if not s or s.startswith("#") or "=" not in s:
        continue
    k, v = s.split("=", 1)
    kv[k.strip()] = v.strip().strip('"').strip("'")

env_vars = {}
for key in ("FAL_KEY", "RUNWAYML_API_SECRET", "NOTION_TOKEN"):
    if kv.get(key):
        env_vars[key] = {"type": "secret_text", "value": kv[key]}

if not env_vars:
    raise SystemExit("未在 .env 中读取到 FAL_KEY / RUNWAYML_API_SECRET / NOTION_TOKEN")

payload = {
    "deployment_configs": {
        "production": {"env_vars": env_vars},
        "preview": {"env_vars": env_vars},
    }
}
req = urllib.request.Request(
    f"https://api.cloudflare.com/client/v4/accounts/{aid}/pages/projects/{proj}",
    data=json.dumps(payload).encode("utf-8"),
    method="PATCH",
    headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"},
)
with urllib.request.urlopen(req, timeout=30) as r:
    res = json.loads(r.read().decode("utf-8"))
    if not res.get("success"):
        raise SystemExit(f"写入失败: {res}")
    print("[OK] 已将常开 Mac .env 中的密钥加密同步至 Cloudflare Pages:", list(env_vars.keys()))
PY
