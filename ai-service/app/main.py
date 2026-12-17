"""FastAPI local AI Service (bind 127.0.0.1 only, protected by X-Internal-Token)."""

from __future__ import annotations

import hmac
import os
from pathlib import Path
from typing import Literal

from fastapi import Depends, FastAPI, Header, HTTPException, status
from pydantic import BaseModel, Field

from app.predictor import IntentPredictor

AI_SERVICE_DIR = Path(__file__).resolve().parent.parent
WORKSPACE_ROOT = AI_SERVICE_DIR.parent


def _load_root_dotenv() -> None:
    env_path = WORKSPACE_ROOT / ".env"
    if not env_path.exists():
        return
    for raw_line in env_path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        key = key.strip()
        value = value.strip()
        if (value.startswith('"') and value.endswith('"')) or (
            value.startswith("'") and value.endswith("'")
        ):
            value = value[1:-1]
        if key and key not in os.environ:
            os.environ[key] = value


_load_root_dotenv()

APP_ENV = os.environ.get("APP_ENV", os.environ.get("NODE_ENV", "development")).strip().lower()
AI_INTERNAL_TOKEN = os.environ.get("AI_INTERNAL_TOKEN", "").strip()
AI_CONFIDENCE_THRESHOLD = float(os.environ.get("AI_CONFIDENCE_THRESHOLD", "0.55").strip() or "0.55")
AI_LOG_LOW_CONFIDENCE = (
    os.environ.get("AI_LOG_LOW_CONFIDENCE", "false").strip().lower() == "true"
)

if len(AI_INTERNAL_TOKEN) < 32 or "CHANGE_ME" in AI_INTERNAL_TOKEN.upper():
    raise RuntimeError(
        "AI_INTERNAL_TOKEN bị thiếu hoặc đang dùng giá trị mẫu. Hãy chạy `npm run generate-secrets`."
    )

is_production = APP_ENV == "production"

app = FastAPI(
    title="Messener Fake — Local AI Assistant Service",
    version="1.0.0",
    docs_url=None if is_production else "/docs",
    redoc_url=None if is_production else "/redoc",
    openapi_url=None if is_production else "/openapi.json",
)

predictor = IntentPredictor(
    confidence_threshold=AI_CONFIDENCE_THRESHOLD,
    log_low_confidence=AI_LOG_LOW_CONFIDENCE,
)


class HistoryItem(BaseModel):
    role: Literal["user", "assistant"]
    text: str = Field(..., min_length=1, max_length=500)


class PredictRequest(BaseModel):
    message: str = Field(..., min_length=1, max_length=500)
    history: list[HistoryItem] = Field(default_factory=list, max_length=10)


class PredictResponse(BaseModel):
    intent: str
    confidence: float
    reply: str
    fallback: bool
    suggestions: list[str]


def verify_internal_token(
    x_internal_token: str | None = Header(default=None, alias="X-Internal-Token"),
) -> None:
    if not x_internal_token or not hmac.compare_digest(x_internal_token, AI_INTERNAL_TOKEN):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Token xác thực nội bộ không hợp lệ",
        )


@app.get("/health")
def health() -> dict[str, object]:
    return {
        "status": "ok",
        "service": "ai-service",
        "model": predictor.get_metadata(),
    }


@app.post("/predict", response_model=PredictResponse, dependencies=[Depends(verify_internal_token)])
def predict(req: PredictRequest) -> dict[str, object]:
    history_dicts = [{"role": h.role, "text": h.text} for h in req.history]
    return predictor.predict(req.message, history_dicts)


@app.post("/reload", dependencies=[Depends(verify_internal_token)])
def reload_model() -> dict[str, object]:
    meta = predictor.load_model()
    return {
        "status": "reloaded",
        "model": meta,
    }
