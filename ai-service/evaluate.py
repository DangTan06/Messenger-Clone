"""Evaluate the saved model in models/intent_model.joblib and export reports."""

from __future__ import annotations

import json
from pathlib import Path

import joblib
from sklearn.metrics import (
    accuracy_score,
    classification_report,
    confusion_matrix,
    precision_recall_fscore_support,
)

from app.nlp import normalize_text

BASE_DIR = Path(__file__).resolve().parent
MODELS_DIR = BASE_DIR / "models"
MODEL_PATH = MODELS_DIR / "intent_model.joblib"
REPORTS_DIR = BASE_DIR / "reports"
REPORT_TXT_PATH = REPORTS_DIR / "evaluation_report.txt"
REPORT_JSON_PATH = REPORTS_DIR / "evaluation_metrics.json"


def format_confusion_matrix(labels: list[str], matrix: list[list[int]]) -> str:
    col_width = max(max(len(lbl) for lbl in labels), 6)
    header = " " * (col_width + 2) + " ".join(f"{i:3d}" for i in range(len(labels)))
    lines = ["Chú thích chỉ số intent:"]
    for idx, lbl in enumerate(labels):
        lines.append(f"  [{idx:2d}] {lbl}")
    lines.append("")
    lines.append(header)
    for idx, row in enumerate(matrix):
        row_str = " ".join(f"{val:3d}" for val in row)
        lines.append(f"{labels[idx]:>{col_width}} | {row_str}")
    return "\n".join(lines)


def main() -> None:
    if not MODEL_PATH.exists():
        raise FileNotFoundError(
            f"Chưa tìm thấy model tại {MODEL_PATH}. Hãy chạy `python train.py` trước."
        )

    REPORTS_DIR.mkdir(parents=True, exist_ok=True)
    artifact = joblib.load(MODEL_PATH)
    pipeline = artifact["pipeline"]
    test_samples = artifact["test_samples"]
    metadata = artifact.get("metadata", {})

    raw_texts = [item["text"] for item in test_samples]
    y_true = [item["intent"] for item in test_samples]
    x_norm = [normalize_text(t, strip_accents=False) for t in raw_texts]
    x_no_accent = [normalize_text(t, strip_accents=True) for t in raw_texts]

    y_pred = list(pipeline.predict(x_norm))
    y_proba = pipeline.predict_proba(x_norm)
    classes = list(pipeline.classes_)
    y_pred_no_accent = list(pipeline.predict(x_no_accent))

    acc = float(accuracy_score(y_true, y_pred))
    acc_no_accent = float(accuracy_score(y_true, y_pred_no_accent))
    prec_macro, rec_macro, f1_macro, _ = precision_recall_fscore_support(
        y_true, y_pred, average="macro", zero_division=0
    )

    cls_report_text = classification_report(y_true, y_pred, digits=4, zero_division=0)
    cls_report_dict = classification_report(y_true, y_pred, output_dict=True, zero_division=0)
    cm = confusion_matrix(y_true, y_pred, labels=classes).tolist()

    misclassified: list[dict[str, object]] = []
    for raw_text, true_lbl, pred_lbl, probs in zip(raw_texts, y_true, y_pred, y_proba):
        if true_lbl != pred_lbl:
            best_idx = int(probs.argmax())
            misclassified.append(
                {
                    "text": raw_text,
                    "true_intent": true_lbl,
                    "predicted_intent": pred_lbl,
                    "confidence": round(float(probs[best_idx]), 4),
                }
            )

    summary_lines = [
        "=== BÁO CÁO ĐÁNH GIÁ MODEL AI ASSISTANT ===",
        f"Thời gian train    : {metadata.get('trained_at', 'N/A')}",
        f"Số mẫu test        : {len(y_true)}",
        f"Accuracy (có dấu)  : {acc:.4f}",
        f"Accuracy (ko dấu)  : {acc_no_accent:.4f}",
        f"Precision (macro)  : {prec_macro:.4f}",
        f"Recall (macro)     : {rec_macro:.4f}",
        f"F1-score (macro)   : {f1_macro:.4f}",
        "",
        "=== CLASSIFICATION REPORT ===",
        cls_report_text,
        "=== CONFUSION MATRIX ===",
        format_confusion_matrix(classes, cm),
        "",
        f"=== CÁC CÂU BỊ ĐOÁN SAI ({len(misclassified)}) ===",
    ]

    if not misclassified:
        summary_lines.append("Không có câu nào bị đoán sai trên tập test!")
    else:
        for item in misclassified:
            summary_lines.append(
                f"- \"{item['text']}\" | Đúng: {item['true_intent']} -> Đoán: {item['predicted_intent']} (conf={item['confidence']})"
            )

    report_content = "\n".join(summary_lines)
    REPORT_TXT_PATH.write_text(report_content, encoding="utf-8")

    metrics_payload = {
        "trained_at": metadata.get("trained_at"),
        "num_test": len(y_true),
        "accuracy": round(acc, 4),
        "accuracy_unaccented": round(acc_no_accent, 4),
        "precision_macro": round(float(prec_macro), 4),
        "recall_macro": round(float(rec_macro), 4),
        "f1_macro": round(float(f1_macro), 4),
        "classes": classes,
        "confusion_matrix": cm,
        "classification_report": cls_report_dict,
        "misclassified": misclassified,
    }
    REPORT_JSON_PATH.write_text(
        json.dumps(metrics_payload, ensure_ascii=False, indent=2), encoding="utf-8"
    )

    print(report_content)
    print(f"\nĐã xuất báo cáo văn bản: {REPORT_TXT_PATH}")
    print(f"Đã xuất báo cáo JSON   : {REPORT_JSON_PATH}")


if __name__ == "__main__":
    main()
