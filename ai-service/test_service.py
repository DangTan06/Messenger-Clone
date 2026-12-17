"""Standalone integration and security test for the local FastAPI AI Service."""

from __future__ import annotations

import json
import os
import subprocess
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

AI_DIR = Path(__file__).resolve().parent
WORKSPACE_ROOT = AI_DIR.parent


def load_internal_token() -> str:
    env_file = WORKSPACE_ROOT / ".env"
    for line in env_file.read_text(encoding="utf-8").splitlines():
        if line.startswith("AI_INTERNAL_TOKEN="):
            return line.split("=", 1)[1].strip()
    raise RuntimeError("Không tìm thấy AI_INTERNAL_TOKEN trong .env")


def http_call(
    base_url: str,
    method: str,
    path: str,
    body: dict | None = None,
    headers: dict[str, str] | None = None,
) -> tuple[int, str]:
    data = json.dumps(body).encode("utf-8") if body is not None else None
    req_headers: dict[str, str] = {"Content-Type": "application/json"} if data is not None else {}
    if headers:
        req_headers.update(headers)
    req = urllib.request.Request(f"{base_url}{path}", data=data, headers=req_headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=5) as resp:
            return resp.status, resp.read().decode("utf-8")
    except urllib.error.HTTPError as err:
        return err.code, err.read().decode("utf-8")


def wait_until_ready(base_url: str, timeout_s: float = 10.0) -> None:
    deadline = time.time() + timeout_s
    while time.time() < deadline:
        try:
            st, _ = http_call(base_url, "GET", "/health")
            if st == 200:
                return
        except Exception:
            time.sleep(0.25)
    raise RuntimeError(f"AI Service không phản hồi tại {base_url}")


def main() -> None:
    token = load_internal_token()
    python_exe = sys.executable

    # 1. Test development mode (/docs enabled, X-Internal-Token enforced, predictions)
    dev_env = os.environ.copy()
    dev_env["APP_ENV"] = "development"
    dev_proc = subprocess.Popen(
        [python_exe, "-m", "uvicorn", "app.main:app", "--host", "127.0.0.1", "--port", "8000"],
        cwd=str(AI_DIR),
        env=dev_env,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    )
    try:
        base_url = "http://127.0.0.1:8000"
        wait_until_ready(base_url)

        st_docs, body_docs = http_call(base_url, "GET", "/docs")
        st_oa, _ = http_call(base_url, "GET", "/openapi.json")
        st_health, body_health = http_call(base_url, "GET", "/health")
        assert st_docs == 200 and "SwaggerUIBundle" in body_docs, "Swagger /docs phải hoạt động ở dev"
        assert st_oa == 200, "/openapi.json phải hoạt động ở dev"
        assert st_health == 200, "/health phải trả 200"
        print(f"[OK] GET /docs={st_docs}, /openapi.json={st_oa}, /health={st_health}")
        print(f"     Health payload: {body_health}")

        # Auth checks
        st_no_tok, _ = http_call(base_url, "POST", "/predict", {"message": "xin chào"})
        st_bad_tok, _ = http_call(
            base_url, "POST", "/predict", {"message": "xin chào"}, {"X-Internal-Token": "wrong-token"}
        )
        assert st_no_tok == 401 and st_bad_tok == 401
        print(f"[OK] Token guard /predict: missing={st_no_tok}, invalid={st_bad_tok}")

        # Pydantic validation check (>500 chars)
        st_too_long, _ = http_call(
            base_url, "POST", "/predict", {"message": "a" * 501}, {"X-Internal-Token": token}
        )
        assert st_too_long == 422
        print(f"[OK] Pydantic validation (>500 chars): status={st_too_long}")

        # Real queries
        test_queries = [
            ("xin chao", []),
            ("tao nhom chat the nao", []),
            ("lam sao them thanh vien vao nhom", []),
            ("doi anh dai dien o dau", []),
            ("lam sao gui file", []),
            ("thu hoi tin nhan kieu gi", []),
            ("goi @ai trong nhom the nao", []),
            ("quen mat khau phai lam sao", []),
            ("bi mat ket noi mang", []),
            ("bay gio la may gio", []),
            ("thoi tiet ha noi hom nay", []),
            ("the nao", [{"role": "user", "text": "toi muon tao nhom"}]),
        ]
        print("\n--- Kiểm thử /predict với câu hỏi thực tế ---")
        for q, hist in test_queries:
            st, body = http_call(
                base_url,
                "POST",
                "/predict",
                {"message": q, "history": hist},
                {"X-Internal-Token": token},
            )
            assert st == 200, f"Expected 200, got {st}: {body}"
            data = json.loads(body)
            preview = data["reply"].replace("\n", " ")[:72]
            print(
                f"  Q={q!r:<34} -> intent={data['intent']:<20} conf={data['confidence']:.4f} fallback={str(data['fallback']):<5} | {preview}"
            )

        st_rel_no, _ = http_call(base_url, "POST", "/reload")
        st_rel_ok, _ = http_call(base_url, "POST", "/reload", None, {"X-Internal-Token": token})
        assert st_rel_no == 401 and st_rel_ok == 200
        print(f"\n[OK] /reload guard: missing={st_rel_no}, valid={st_rel_ok}")
    finally:
        dev_proc.terminate()
        dev_proc.wait(timeout=5)

    # 2. Test production mode disables /docs and /openapi.json
    prod_env = os.environ.copy()
    prod_env["APP_ENV"] = "production"
    prod_proc = subprocess.Popen(
        [python_exe, "-m", "uvicorn", "app.main:app", "--host", "127.0.0.1", "--port", "8001"],
        cwd=str(AI_DIR),
        env=prod_env,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    )
    try:
        prod_url = "http://127.0.0.1:8001"
        wait_until_ready(prod_url)
        st_p_docs, _ = http_call(prod_url, "GET", "/docs")
        st_p_oa, _ = http_call(prod_url, "GET", "/openapi.json")
        assert st_p_docs == 404 and st_p_oa == 404
        print(f"[OK] Production mode (APP_ENV=production): /docs={st_p_docs}, /openapi.json={st_p_oa}")
    finally:
        prod_proc.terminate()
        prod_proc.wait(timeout=5)


if __name__ == "__main__":
    main()
