#!/usr/bin/env python3
"""Step 9: Attach PDF pages to every question.

- pdf_qpage: page in book.pdf where the question text is printed (모의고사 본문)
- pdf_epage: page in book.pdf where the worked solution is printed (정답·해설)

Page ranges come from the same table build_questions.py uses, and every value is
verified against the page text before it is written.
"""

import json
import os
import re

import pymupdf

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PDF = os.path.join(ROOT, "book.pdf")
QJSON = os.path.join(ROOT, "data", "questions.json")

# (exam_no, q_start, q_end_exclusive, a_start, a_end_exclusive) — 1-based, inclusive/exclusive as written
EXAM_RANGES = [
    (1, 451, 457, 457, 463),
    (2, 463, 469, 469, 475),
    (3, 475, 481, 481, 487),
    (4, 487, 493, 493, 498),
    (5, 498, 504, 504, 510),
]
MARKER_RE = re.compile(r"⟦[^⟧]+⟧")


def clean(text: str) -> str:
    """Markers · whitespace removed, for robust containment checks."""
    return re.sub(r"\s+", "", MARKER_RE.sub("", text))


def locate(pages_clean, needle, lo, hi):
    """Return the 1-based page in [lo, hi) containing needle, else None."""
    hits = [p for p in range(lo, hi) if needle in pages_clean[p - 1]]
    return hits[0] if hits else None


def main():
    doc = pymupdf.open(PDF)
    pages_clean = [clean(doc[i].get_text()) for i in range(doc.page_count)]

    with open(QJSON, encoding="utf-8") as f:
        payload = json.load(f)
    questions = payload["questions"] if isinstance(payload, dict) else payload

    errors = []
    for q in questions:
        rng = next(r for r in EXAM_RANGES if r[0] == q["exam_no"])
        _, qs, qe, as_, ae = rng

        qkey = clean(q["question"])
        qpage = locate(pages_clean, qkey, qs, qe)
        if qpage is None:
            qpage = locate(pages_clean, qkey[:30], qs, qe)
        if qpage is None:
            errors.append(f'{q["id"]}: question text not found in {qs}~{qe - 1}')
            continue

        ekey = clean(q["explanation"])
        epage = locate(pages_clean, ekey, as_, ae)
        if epage is None:
            epage = locate(pages_clean, ekey[:40], as_, ae)
        if epage is None:
            errors.append(f'{q["id"]}: explanation not found in {as_}~{ae - 1}')
            continue

        if epage < qpage:
            errors.append(f'{q["id"]}: explanation page {epage} before question page {qpage}')
            continue

        q["pdf_qpage"] = qpage
        q["pdf_epage"] = epage

    if errors:
        for e in errors:
            print("ERR", e)
        raise SystemExit(f"{len(errors)} question(s) failed page lookup")

    with open(QJSON, "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, indent=2)
        f.write("\n")

    by_exam = {}
    for q in questions:
        by_exam.setdefault(q["exam_no"], []).append((q["pdf_qpage"], q["pdf_epage"]))
    for no in sorted(by_exam):
        rows = by_exam[no]
        print(f'exam {no}: Q {min(r[0] for r in rows)}~{max(r[0] for r in rows)}'
              f' | A {min(r[1] for r in rows)}~{max(r[1] for r in rows)}')
    print(f"OK {len(questions)} questions updated")


if __name__ == "__main__":
    main()
