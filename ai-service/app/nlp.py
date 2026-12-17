"""Vietnamese text normalization using Python standard library only (unicodedata, re)."""

from __future__ import annotations

import re
import unicodedata

_PUNCT_RE = re.compile(r"[^\w\s]", flags=re.UNICODE)
_UNDERSCORE_RE = re.compile(r"_+")
_MULTISPACE_RE = re.compile(r"\s+")


def strip_vietnamese_accents(text: str) -> str:
    """Remove Vietnamese diacritics using unicodedata and map đ/Đ -> d/D."""
    normalized = unicodedata.normalize("NFC", text)
    replaced = normalized.replace("đ", "d").replace("Đ", "D")
    decomposed = unicodedata.normalize("NFD", replaced)
    stripped = "".join(ch for ch in decomposed if unicodedata.category(ch) != "Mn")
    return unicodedata.normalize("NFC", stripped)


def normalize_text(text: str, strip_accents: bool = False) -> str:
    """Unicode NFC -> lowercase -> strip punctuation -> collapse whitespace."""
    if not text:
        return ""
    value = unicodedata.normalize("NFC", text).lower()
    if strip_accents:
        value = strip_vietnamese_accents(value)
    value = _PUNCT_RE.sub(" ", value)
    value = _UNDERSCORE_RE.sub(" ", value)
    value = _MULTISPACE_RE.sub(" ", value).strip()
    return value
