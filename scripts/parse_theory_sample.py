#!/usr/bin/env python3
"""Step 1: Parse Theory Chapter 1 (p.22~52) from the PDF and validate schema."""

import glob
import json
import os
import re
import pymupdf

MARKER_RE = re.compile(r"⟦[^⟧]+⟧")
SEC_MARKER_RE = re.compile(r"⟦s\s+(\d+)\s*-\s*(\d+)\s*⟧")
END_MARKER_RE = re.compile(r"⟦e\s+(\d+)\s*⟧")
FOOTER_RE = re.compile(r"^자동차정비산업기사 이론·문제 총정리\s*·\s*\d+\s*$")

BLOCK_TYPES = {
    "핵심 한눈에",
    "원리 이해",
    "이야기로 이해",
    "시험 포인트",
    "주의",
    "보충",
    "정비 절차",
    "교차검증",
    "연계",
    "용어 풀이",
    "개념 깊이 보기",
    "그림 속 용어",
}


def parse_ch1(doc: pymupdf.Document, start_pno: int = 21, end_pno: int = 52):
    sections = []
    cur_sec = None
    cur_block = None

    def flush_block():
        nonlocal cur_block
        if cur_sec is not None and cur_block is not None and cur_block["lines"]:
            cur_sec["blocks"].append(cur_block)
        cur_block = None

    def flush_sec(end_page: int):
        nonlocal cur_sec
        flush_block()
        if cur_sec is not None:
            cur_sec["end_page"] = end_page
            sections.append(cur_sec)
        cur_sec = None

    for pno in range(start_pno, end_pno):
        page_num = pno + 1
        page = doc[pno]
        blocks = sorted(page.get_text("blocks"), key=lambda b: (round(b[1], 1), b[0]))

        # Collect image metadata for this page if inside a section
        page_imgs = []
        for idx, img in enumerate(page.get_images(full=True)):
            xref = img[0]
            w, h = img[2], img[3]
            page_imgs.append({"page": page_num, "index": idx, "xref": xref, "width": w, "height": h})

        if cur_sec is not None and page_imgs:
            cur_sec["images"].extend(page_imgs)

        for x0, y0, x1, y1, txt, *_ in blocks:
            if y0 > 790:
                continue
            raw = txt.strip()
            if not raw or FOOTER_RE.match(raw):
                continue

            # Check for section start marker ⟦s X - Y ⟧
            sm = SEC_MARKER_RE.search(raw)
            if sm:
                flush_sec(page_num)
                sec_id = f"{sm.group(1)}-{sm.group(2)}"
                title = MARKER_RE.sub("", raw).strip().replace("\n", " ")
                cur_sec = {
                    "section_id": sec_id,
                    "chapter_id": sm.group(1),
                    "title": title,
                    "textbook_ref": "",
                    "start_page": page_num,
                    "end_page": page_num,
                    "blocks": [],
                    "images": list(page_imgs),
                }
                continue

            # Check for chapter end marker ⟦e X ⟧
            if END_MARKER_RE.search(raw):
                flush_sec(page_num - 1)
                break

            if cur_sec is None:
                continue

            cleaned = MARKER_RE.sub("", raw).strip()
            if not cleaned:
                continue

            # Check textbook reference box
            if cleaned.startswith("교재\n") or cleaned == "교재":
                ref = cleaned.replace("교재\n", "").replace("\n", " / ").strip()
                cur_sec["textbook_ref"] = ref
                continue

            # Skip standalone section number badge (e.g. "1-1")
            if cleaned == cur_sec["section_id"]:
                continue

            lines = [ln.strip() for ln in cleaned.split("\n") if ln.strip()]
            if not lines:
                continue

            first = lines[0]
            if first in BLOCK_TYPES:
                flush_block()
                cur_block = {"type": first, "lines": lines[1:]}
            else:
                if cur_block is None:
                    cur_block = {"type": "본문", "lines": []}
                cur_block["lines"].extend(lines)

    if cur_sec is not None:
        flush_sec(end_pno)

    return sections


def main():
    pdf_path = glob.glob("*.pdf")[0]
    doc = pymupdf.open(pdf_path)
    sections = parse_ch1(doc)

    os.makedirs("data", exist_ok=True)
    out_path = "data/sample_theory_ch1.json"
    with open(out_path, "w", encoding="utf-8") as f:
        json.dump(sections, f, ensure_ascii=False, indent=2)

    print(f"Extracted {len(sections)} sections -> {out_path}")
    for s in sections:
        btypes = [b["type"] for b in s["blocks"]]
        print(f"  §{s['section_id']} ({s['start_page']}~{s['end_page']}p): {s['title']} | imgs={len(s['images'])} | blocks={btypes}")


if __name__ == "__main__":
    main()
