#!/usr/bin/env python3
"""Step 2: Parse all PART 3 Quick Summary sections (p.511~526) into data/summary.json."""

import glob
import json
import os
import re
import pymupdf

MARKER_RE = re.compile(r"⟦[^⟧]+⟧")
FOOTER_RE = re.compile(r"^자동차정비산업기사 이론·문제 총정리\s*·\s*\d+\s*$")


def parse_chapter_summaries(doc: pymupdf.Document, start_pno: int = 510, end_pno: int = 515):
    """Parse 요약 ① 장별 핵심 요약 (p.511~515) from 2-column layout."""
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

    chapters = []
    cur_ch = None
    cur_item = ""
    ch_head_re = re.compile(r"^(\d{1,2})장\s+(.+)$")
    sec_end_re = re.compile(r"§(\d+-\d+)\s*$")

    def flush_item():
        nonlocal cur_item
        if cur_ch is not None and cur_item.strip():
            txt = cur_item.strip()
            sec_id = None
            m = sec_end_re.search(txt)
            if m:
                sec_id = m.group(1)
                txt = txt[:m.start()].strip()
            cur_ch["items"].append({"text": txt, "section_id": sec_id})
        cur_item = ""

    for ln in col_lines:
        hm = ch_head_re.match(ln)
        if hm:
            flush_item()
            cur_ch = {"chapter_id": hm.group(1), "title": hm.group(2).strip(), "items": []}
            chapters.append(cur_ch)
            continue
        if cur_ch is None:
            continue
        cur_item = (cur_item + " " + ln).strip() if cur_item else ln
        if sec_end_re.search(cur_item):
            flush_item()

    flush_item()
    return chapters


def parse_key_numbers(doc: pymupdf.Document, start_pno: int = 515, end_pno: int = 521):
    """Parse 요약 ② 핵심 수치 총정리 (p.516~521)."""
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
        words = page.get_text("words")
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
    """Parse 요약 ④ 용어 사전 (p.524~526)."""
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

    chapter_summaries = parse_chapter_summaries(doc)
    key_numbers = parse_key_numbers(doc)
    glossary = parse_glossary(doc)

    os.makedirs("data", exist_ok=True)
    out_path = "data/summary.json"
    with open(out_path, "w", encoding="utf-8") as f:
        json.dump(
            {
                "chapter_summaries": chapter_summaries,
                "key_numbers": key_numbers,
                "glossary": glossary,
            },
            f,
            ensure_ascii=False,
            indent=2,
        )

    size_kb = os.path.getsize(out_path) / 1024
    total_bullets = sum(len(c["items"]) for c in chapter_summaries)
    print(
        f"Built summary -> {out_path} ({size_kb:.1f} KB): "
        f"{len(chapter_summaries)} chapter summaries ({total_bullets} bullets), "
        f"{len(key_numbers)} key numbers, {len(glossary)} glossary entries"
    )


if __name__ == "__main__":
    main()
