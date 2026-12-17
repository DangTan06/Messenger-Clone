"""Local intent predictor: loads only from models/, handles context, templates, and safe metadata logging."""

from __future__ import annotations

import json
import random
import threading
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo

import joblib

from app.nlp import normalize_text

BASE_DIR = Path(__file__).resolve().parent.parent
MODELS_DIR = (BASE_DIR / "models").resolve()
DEFAULT_MODEL_FILENAME = "intent_model.joblib"
LOGS_DIR = (BASE_DIR / "logs").resolve()
LOW_CONF_LOG_PATH = LOGS_DIR / "low_confidence.jsonl"
MAX_LOG_BYTES = 1 * 1024 * 1024  # 1 MB rotation limit

VN_TZ = ZoneInfo("Asia/Ho_Chi_Minh")

DEFAULT_SUGGESTIONS = [
    "Làm sao để tạo nhóm chat mới?",
    "Cách gửi ảnh hoặc tệp đính kèm?",
    "Làm sao thu hồi tin nhắn đã gửi?",
    "Cách gọi @ai trong hội thoại nhóm?",
]

FALLBACK_REPLIES = [
    "Xin lỗi, mình chưa hiểu rõ yêu cầu của bạn lắm. Mình chỉ hỗ trợ hướng dẫn sử dụng các tính năng của Messener Fake — bạn có thể chọn một trong các gợi ý bên dưới nhé!",
    "Mình chưa chắc chắn ý câu hỏi này. Bạn có thể diễn đạt rõ hơn hoặc thử một trong các câu hỏi gợi ý về Messener Fake bên dưới nhé!",
]


class IntentPredictor:
    def __init__(
        self,
        confidence_threshold: float = 0.55,
        log_low_confidence: bool = False,
        model_filename: str = DEFAULT_MODEL_FILENAME,
    ) -> None:
        self._lock = threading.RLock()
        self.confidence_threshold = confidence_threshold
        self.log_low_confidence = log_low_confidence
        self._model_path = self._resolve_safe_model_path(model_filename)

        self._pipeline: Any = None
        self._classes: list[str] = []
        self._responses: dict[str, list[str]] = {}
        self._metadata: dict[str, Any] = {}

        self.load_model()

    @staticmethod
    def _resolve_safe_model_path(filename: str) -> Path:
        """Strictly ensure .joblib is only loaded from the project's models/ directory."""
        candidate = (MODELS_DIR / filename).resolve()
        if candidate.parent != MODELS_DIR or candidate.suffix != ".joblib":
            raise ValueError("Đường dẫn model không hợp lệ; chỉ được nạp tệp .joblib trong models/.")
        return candidate

    def load_model(self) -> dict[str, Any]:
        with self._lock:
            if not self._model_path.exists():
                raise FileNotFoundError(
                    f"Chưa tìm thấy file model tại {self._model_path}. Hãy chạy `python train.py`."
                )
            artifact = joblib.load(self._model_path)
            self._pipeline = artifact["pipeline"]
            self._classes = list(artifact["classes"])
            self._responses = dict(artifact["responses"])
            self._metadata = dict(artifact.get("metadata", {}))
            return self.get_metadata()

    def get_metadata(self) -> dict[str, Any]:
        with self._lock:
            return {
                "loaded": self._pipeline is not None,
                "trained_at": self._metadata.get("trained_at"),
                "num_intents": self._metadata.get("num_intents", len(self._classes)),
                "num_raw_samples": self._metadata.get("num_raw_samples"),
                "test_accuracy": self._metadata.get("test_accuracy"),
                "test_f1_macro": self._metadata.get("test_f1_macro"),
                "confidence_threshold": self.confidence_threshold,
            }

    def _predict_single(self, normalized_text: str) -> tuple[str, float]:
        probs = self._pipeline.predict_proba([normalized_text])[0]
        best_idx = int(probs.argmax())
        return str(self._classes[best_idx]), float(probs[best_idx])

    @staticmethod
    def _format_reply_template(template: str) -> str:
        if "{time}" not in template and "{date}" not in template:
            return template
        now_vn = datetime.now(VN_TZ)
        return template.format(
            time=now_vn.strftime("%H:%M"),
            date=now_vn.strftime("%d/%m/%Y"),
        )

    def _log_low_confidence_metadata(
        self, intent: str, confidence: float, message_length: int, fallback: bool
    ) -> None:
        """Log strictly metadata ONLY (never plaintext message, history, or user identifiers)."""
        if not self.log_low_confidence:
            return
        try:
            LOGS_DIR.mkdir(parents=True, exist_ok=True)
            if LOW_CONF_LOG_PATH.exists() and LOW_CONF_LOG_PATH.stat().st_size >= MAX_LOG_BYTES:
                rotated = LOGS_DIR / "low_confidence.jsonl.1"
                if rotated.exists():
                    rotated.unlink()
                LOW_CONF_LOG_PATH.rename(rotated)

            record = {
                "timestamp": datetime.now(timezone.utc).isoformat(),
                "intent": intent,
                "confidence": round(confidence, 4),
                "message_length": message_length,
                "fallback": fallback,
            }
            with LOW_CONF_LOG_PATH.open("a", encoding="utf-8") as f:
                f.write(json.dumps(record, ensure_ascii=False) + "\n")
        except OSError:
            pass

    def predict(self, message: str, history: list[dict[str, str]] | None = None) -> dict[str, Any]:
        with self._lock:
            if self._pipeline is None:
                raise RuntimeError("Model chưa được nạp.")

            norm_msg = normalize_text(message, strip_accents=False)
            if not norm_msg:
                return {
                    "intent": "out_of_scope",
                    "confidence": 0.0,
                    "reply": random.choice(FALLBACK_REPLIES),
                    "fallback": True,
                    "suggestions": list(DEFAULT_SUGGESTIONS),
                }

            intent, confidence = self._predict_single(norm_msg)
            word_count = len(norm_msg.split())

            # Context fallback: for short messages (<= 4 words) or low confidence,
            # try combining previous user message + current message and keep if higher confidence.
            if (word_count <= 4 or confidence < self.confidence_threshold) and history:
                prev_user_text = ""
                for item in reversed(history):
                    if item.get("role") == "user" and item.get("text"):
                        candidate_prev = normalize_text(item["text"], strip_accents=False)
                        if candidate_prev and candidate_prev != norm_msg:
                            prev_user_text = candidate_prev
                            break
                if prev_user_text:
                    combined = f"{prev_user_text} {norm_msg}"
                    ctx_intent, ctx_conf = self._predict_single(combined)
                    if ctx_conf > confidence:
                        intent, confidence = ctx_intent, ctx_conf

            is_low_conf = confidence < self.confidence_threshold
            is_oos = intent == "out_of_scope"
            fallback = is_low_conf or is_oos

            if is_low_conf:
                self._log_low_confidence_metadata(
                    intent=intent,
                    confidence=confidence,
                    message_length=len(message),
                    fallback=True,
                )
                reply = random.choice(FALLBACK_REPLIES)
                suggestions = list(DEFAULT_SUGGESTIONS)
            elif is_oos:
                reply = random.choice(self._responses.get("out_of_scope", FALLBACK_REPLIES))
                suggestions = list(DEFAULT_SUGGESTIONS)
            else:
                choices = self._responses.get(intent, FALLBACK_REPLIES)
                reply = self._format_reply_template(random.choice(choices))
                suggestions = []

            return {
                "intent": intent,
                "confidence": round(confidence, 4),
                "reply": reply,
                "fallback": fallback,
                "suggestions": suggestions,
            }
