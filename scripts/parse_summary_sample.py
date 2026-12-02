#!/usr/bin/env python3
"""Step 1: Parse PART 3 Quick Summary (p.516~521 key numbers & p.524~526 glossary)."""

import glob
import json
import os
import re
import pymupdf

MARKER_RE = re.compile(r"⟦[^⟧]+⟧")
FOOTER_RE = re.compile(r"^자동차정비산업기사 이론·문제 총정리\s*·\s*\d+\s*$")


def parse_key_numbers(doc: pymupdf.Document, start_pno: int = 515, end_pno: int = 521):
    """Parse 요약 ② 핵심 수치 총정리 (p.516~521) using word x-coordinates."""
    rows = []
    cur_category = ""
    cur_item = ""
    cur_values = []

    def flush():
        nonlocal cur_item, cur_values
        if cur_item and cur_values:
            rows.append({
                "category": cur_category,
                "item": cur_item,
                "value": " ".join(cur_values).strip(),
            })
        cur_item = ""
        cur_values = []

    for pno in range(start_pno, end_pno):
        page = doc[pno]
        words = page.get_text("words")  # (x0, y0, x1, y1, word, block_no, line_no, word_no)
        # Group words by approximate y0 (line)
        lines_by_y = {}
        for x0, y0, x1, y1, w, *_ in words:
            if y0 > 790 or y0 < 115:
                continue
            w_clean = MARKER_RE.sub("", w).strip()
            if not w_clean:
                continue
            yk = round(y0 / 4.0) * 4
            lines_by_y.setdefault(yk, []).append((x0, w_clean))

        for yk in sorted(lines_by_y.keys()):
            line_words = sorted(lines_by_y[yk], key=lambda t: t[0])
            cat_w = [w for x, w in line_words if x < 125]
            item_w = [w for x, w in line_words if 125 <= x < 340]
            val_w = [w for x, w in line_words if x >= 340]

            cat_txt = " ".join(cat_w).strip()
            item_txt = " ".join(item_w).strip()
            val_txt = " ".join(val_w).strip()

            if cat_txt == "구분" and item_txt == "항목":
                continue

            if cat_txt:
                flush()
                cur_category = cat_txt

            if item_txt:
                flush()
                cur_item = item_txt
                if val_txt:
                    cur_values.append(val_txt)
            elif val_txt:
                cur_values.append(val_txt)

    flush()
    return rows


def parse_glossary(doc: pymupdf.Document, start_pno: int = 523, end_pno: int = 526):
    """Parse 요약 ④ 용어 사전 (p.524~526) from 2-column layout."""
    col_lines = []
    for pno in range(start_pno, end_pno):
        page = doc[pno]
        mid_x = page.rect.width / 2.0
        blocks = page.get_text("blocks")
        left, right = [], []
        for x0, y0, x1, y1, txt, *_ in blocks:
            if y0 > 790:
                continue
            if pno == start_pno and y0 < 105:
                continue
            cleaned = MARKER_RE.sub("", txt).strip()
            if not cleaned or FOOTER_RE.match(cleaned):
                continue
            if x0 < mid_x - 10:
                left.append((y0, cleaned))
            else:
                right.append((y0, cleaned))
        left.sort(key=lambda b: b[0])
        right.sort(key=lambda b: b[0])
        for _, txt in left + right:
            for ln in txt.split("\n"):
                ln = ln.strip()
                if ln:
                    col_lines.append(ln)

    entries = []
    cur = ""
    sec_re = re.compile(r"§([\d\-,\s]+)$")

    def flush(text: str):
        text = text.strip()
        if " — " not in text:
            return
        term, rest = text.split(" — ", 1)
        sec_ids = []
        m = sec_re.search(rest)
        if m:
            sec_ids = [s.strip() for s in m.group(1).split(",") if s.strip()]
            rest = rest[:m.start()].strip()
        entries.append({
            "term": term.strip(),
            "definition": rest,
            "section_ids": sec_ids,
        })

    for ln in col_lines:
        if " — " in ln and cur:
            flush(cur)
            cur = ln
        else:
            cur = (cur + " " + ln).strip() if cur else ln
    if cur:
        flush(cur)

    return entries


def main():
    pdf_path = glob.glob("*.pdf")[0]
    doc = pymupdf.open(pdf_path)

    key_numbers = parse_key_numbers(doc)
    glossary = parse_glossary(doc)

    os.makedirs("data", exist_ok=True)
    out_path = "data/sample_summary.json"
    with open(out_path, "w", encoding="utf-8") as f:
        json.dump({"key_numbers": key_numbers, "glossary": glossary}, f, ensure_ascii=False, indent=2)

    print(f"Extracted {len(key_numbers)} key numbers, {len(glossary)} glossary entries -> {out_path}")
    print("Sample key_numbers[0..2]:", json.dumps(key_numbers[:3], ensure_ascii=False, indent=2))
    print("Sample glossary[0..2]:", json.dumps(glossary[:3], ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
