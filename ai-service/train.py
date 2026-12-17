"""Train the local Vietnamese intent classification model from data/intents.json."""

from __future__ import annotations

import json
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import joblib
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import accuracy_score, classification_report, precision_recall_fscore_support
from sklearn.model_selection import StratifiedKFold, train_test_split
from sklearn.pipeline import FeatureUnion, Pipeline

from app.nlp import normalize_text

BASE_DIR = Path(__file__).resolve().parent
DATA_PATH = BASE_DIR / "data" / "intents.json"
MODELS_DIR = BASE_DIR / "models"
MODEL_PATH = MODELS_DIR / "intent_model.joblib"
REPORTS_DIR = BASE_DIR / "reports"
TRAIN_REPORT_PATH = REPORTS_DIR / "train_metrics.json"

RANDOM_STATE = 42


def build_pipeline() -> Pipeline:
    """Word (1,2) + Char_wb (2,5) TF-IDF FeatureUnion + balanced LogisticRegression."""
    return Pipeline(
        [
            (
                "features",
                FeatureUnion(
                    [
                        (
                            "word_tfidf",
                            TfidfVectorizer(
                                analyzer="word",
                                ngram_range=(1, 2),
                                sublinear_tf=True,
                            ),
                        ),
                        (
                            "char_tfidf",
                            TfidfVectorizer(
                                analyzer="char_wb",
                                ngram_range=(2, 5),
                                sublinear_tf=True,
                            ),
                        ),
                    ]
                ),
            ),
            (
                "clf",
                LogisticRegression(
                    max_iter=1000,
                    class_weight="balanced",
                    random_state=RANDOM_STATE,
                ),
            ),
        ]
    )


def augment_with_unaccented(texts: list[str], labels: list[str]) -> tuple[list[str], list[str]]:
    """Use both accented and accent-stripped forms for every training sample."""
    aug_texts: list[str] = []
    aug_labels: list[str] = []
    for raw_text, label in zip(texts, labels):
        with_accents = normalize_text(raw_text, strip_accents=False)
        without_accents = normalize_text(raw_text, strip_accents=True)
        if with_accents:
            aug_texts.append(with_accents)
            aug_labels.append(label)
        if without_accents and without_accents != with_accents:
            aug_texts.append(without_accents)
            aug_labels.append(label)
    return aug_texts, aug_labels


def load_dataset(path: Path) -> tuple[list[str], list[str], dict[str, list[str]]]:
    with path.open("r", encoding="utf-8") as f:
        payload = json.load(f)

    intents = payload.get("intents", [])
    if not intents:
        raise ValueError("intents.json không có dữ liệu intents.")

    texts: list[str] = []
    labels: list[str] = []
    responses: dict[str, list[str]] = {}

    for item in intents:
        name = str(item["name"]).strip()
        patterns = item.get("patterns", [])
        resps = item.get("responses", [])
        if not name or not patterns or not resps:
            raise ValueError(f"Intent '{name}' thiếu patterns hoặc responses.")
        responses[name] = [str(r) for r in resps]

        seen: set[str] = set()
        for p in patterns:
            raw = str(p).strip()
            norm = normalize_text(raw, strip_accents=False)
            if norm and norm not in seen:
                seen.add(norm)
                texts.append(raw)
                labels.append(name)

    return texts, labels, responses


def run_5fold_cv(train_texts: list[str], train_labels: list[str]) -> dict[str, float]:
    """Leak-free 5-fold StratifiedKFold CV (augmentation happens strictly inside each fold)."""
    skf = StratifiedKFold(n_splits=5, shuffle=True, random_state=RANDOM_STATE)
    accs: list[float] = []
    f1s: list[float] = []

    for fold_train_idx, fold_val_idx in skf.split(train_texts, train_labels):
        fold_x_tr_raw = [train_texts[i] for i in fold_train_idx]
        fold_y_tr_raw = [train_labels[i] for i in fold_train_idx]
        fold_x_val = [normalize_text(train_texts[i], strip_accents=False) for i in fold_val_idx]
        fold_y_val = [train_labels[i] for i in fold_val_idx]

        aug_x, aug_y = augment_with_unaccented(fold_x_tr_raw, fold_y_tr_raw)
        pipe = build_pipeline()
        pipe.fit(aug_x, aug_y)
        preds = pipe.predict(fold_x_val)

        accs.append(float(accuracy_score(fold_y_val, preds)))
        _, _, f1_macro, _ = precision_recall_fscore_support(
            fold_y_val, preds, average="macro", zero_division=0
        )
        f1s.append(float(f1_macro))

    mean_acc = sum(accs) / len(accs)
    mean_f1 = sum(f1s) / len(f1s)
    std_acc = (sum((a - mean_acc) ** 2 for a in accs) / len(accs)) ** 0.5
    std_f1 = (sum((v - mean_f1) ** 2 for v in f1s) / len(f1s)) ** 0.5

    return {
        "cv_folds": 5,
        "cv_accuracy_mean": round(mean_acc, 4),
        "cv_accuracy_std": round(std_acc, 4),
        "cv_f1_macro_mean": round(mean_f1, 4),
        "cv_f1_macro_std": round(std_f1, 4),
    }


def main() -> None:
    MODELS_DIR.mkdir(parents=True, exist_ok=True)
    REPORTS_DIR.mkdir(parents=True, exist_ok=True)

    raw_texts, raw_labels, responses = load_dataset(DATA_PATH)
    unique_intents = sorted(set(raw_labels))

    # Split 80/20 stratified BEFORE augmentation to avoid accented/unaccented leakage
    x_train_raw, x_test_raw, y_train_raw, y_test_raw = train_test_split(
        raw_texts,
        raw_labels,
        test_size=0.2,
        stratify=raw_labels,
        random_state=RANDOM_STATE,
    )

    cv_metrics = run_5fold_cv(x_train_raw, y_train_raw)

    x_train_aug, y_train_aug = augment_with_unaccented(x_train_raw, y_train_raw)
    x_test_norm = [normalize_text(t, strip_accents=False) for t in x_test_raw]
    x_test_unaccented = [normalize_text(t, strip_accents=True) for t in x_test_raw]

    pipeline = build_pipeline()
    pipeline.fit(x_train_aug, y_train_aug)

    y_pred = pipeline.predict(x_test_norm)
    y_pred_unaccented = pipeline.predict(x_test_unaccented)

    acc = float(accuracy_score(y_test_raw, y_pred))
    acc_unaccented = float(accuracy_score(y_test_raw, y_pred_unaccented))
    prec_macro, rec_macro, f1_macro, _ = precision_recall_fscore_support(
        y_test_raw, y_pred, average="macro", zero_division=0
    )

    report_dict: dict[str, Any] = classification_report(
        y_test_raw, y_pred, output_dict=True, zero_division=0
    )
    report_text = classification_report(y_test_raw, y_pred, digits=4, zero_division=0)

    trained_at = datetime.now(timezone.utc).isoformat()
    metrics_summary = {
        "trained_at": trained_at,
        "random_state": RANDOM_STATE,
        "num_intents": len(unique_intents),
        "num_raw_samples": len(raw_texts),
        "num_train_raw": len(x_train_raw),
        "num_train_augmented": len(x_train_aug),
        "num_test": len(x_test_raw),
        "test_accuracy": round(acc, 4),
        "test_accuracy_unaccented": round(acc_unaccented, 4),
        "test_precision_macro": round(float(prec_macro), 4),
        "test_recall_macro": round(float(rec_macro), 4),
        "test_f1_macro": round(float(f1_macro), 4),
        "cross_validation": cv_metrics,
        "per_intent": {
            intent: {
                "precision": round(float(report_dict[intent]["precision"]), 4),
                "recall": round(float(report_dict[intent]["recall"]), 4),
                "f1": round(float(report_dict[intent]["f1-score"]), 4),
                "support": int(report_dict[intent]["support"]),
            }
            for intent in unique_intents
            if intent in report_dict
        },
    }

    artifact = {
        "pipeline": pipeline,
        "classes": list(pipeline.classes_),
        "responses": responses,
        "test_samples": [{"text": t, "intent": y} for t, y in zip(x_test_raw, y_test_raw)],
        "metadata": metrics_summary,
    }

    joblib.dump(artifact, MODEL_PATH)
    with TRAIN_REPORT_PATH.open("w", encoding="utf-8") as f:
        json.dump(metrics_summary, f, ensure_ascii=False, indent=2)

    print("=== KẾT QUẢ HUẤN LUYỆN MODEL AI ASSISTANT ===")
    print(f"Số intent          : {len(unique_intents)}")
    print(f"Tổng mẫu gốc       : {len(raw_texts)} (Train: {len(x_train_raw)} -> Augmented: {len(x_train_aug)}, Test: {len(x_test_raw)})")
    print(f"5-Fold CV Accuracy : {cv_metrics['cv_accuracy_mean']:.4f} (+/- {cv_metrics['cv_accuracy_std']:.4f})")
    print(f"5-Fold CV F1 Macro : {cv_metrics['cv_f1_macro_mean']:.4f} (+/- {cv_metrics['cv_f1_macro_std']:.4f})")
    print(f"Test Accuracy      : {acc:.4f}")
    print(f"Test Acc (no dấu)  : {acc_unaccented:.4f}")
    print(f"Test Precision Mac : {prec_macro:.4f}")
    print(f"Test Recall Macro  : {rec_macro:.4f}")
    print(f"Test F1 Macro      : {f1_macro:.4f}")
    print("\n--- Classification Report (Test Set) ---")
    print(report_text)
    print(f"Đã lưu model tại   : {MODEL_PATH}")
    print(f"Đã lưu metrics tại : {TRAIN_REPORT_PATH}")


if __name__ == "__main__":
    main()
