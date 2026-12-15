"""Cloudflare R2 无损资产上传客户端（S3 兼容协议）"""
import mimetypes
import os
from datetime import datetime
from pathlib import Path
import boto3
from dotenv import load_dotenv

BASE_DIR = Path(__file__).resolve().parent.parent
load_dotenv(BASE_DIR / ".env")


def get_r2_client():
    account_id = os.getenv("R2_ACCOUNT_ID", "").strip()
    access_key = os.getenv("R2_ACCESS_KEY_ID", "").strip()
    secret_key = os.getenv("R2_SECRET_ACCESS_KEY", "").strip()
    if not (account_id and access_key and secret_key):
        raise RuntimeError("请先在 .env 中配置 R2_ACCOUNT_ID / R2_ACCESS_KEY_ID / R2_SECRET_ACCESS_KEY")
    return boto3.client(
        "s3",
        endpoint_url=f"https://{account_id}.r2.cloudflarestorage.com",
        aws_access_key_id=access_key,
        aws_secret_access_key=secret_key,
        region_name="auto",
    )


def upload_file(local_path: str, category: str = "drafts") -> dict:
    p = Path(local_path).resolve()
    bucket = os.getenv("R2_BUCKET_NAME", "").strip()
    pub_domain = os.getenv("R2_PUBLIC_DOMAIN", "").strip().rstrip("/")
    ts = datetime.utcnow().strftime("%Y%m%d_%H%M%S")
    key = f"{category.strip('/')}/{ts}_{p.name}"
    mime, _ = mimetypes.guess_type(str(p))
    extra = {"ContentType": mime or "application/octet-stream"}
    s3 = get_r2_client()
    s3.upload_file(str(p), bucket, key, ExtraArgs=extra)
    return {"bucket": bucket, "key": key, "url": f"{pub_domain}/{key}"}
