#!/usr/bin/env python3
"""Step 2: Parse all Theory chapters (0~10, p.9~449) into data/theory/.

Outputs:
  data/theory/theory.json        full combined data (kept for compatibility)
  data/theory/theory_index.json  chapter/section index (for lazy loading)
  data/theory/ch<N>.json         one file per chapter (loaded on demand)
"""

import glob
import json
import os
import re
import pymupdf

MARKER_RE = re.compile(r"⟦[^⟧]+⟧")
CH_MARKER_RE = re.compile(r"⟦c\s*h\s*([\d\s]+)⟧")
SEC_MARKER_RE = re.compile(r"⟦s\s*([\d\s]+)-\s*([\d\s]+)⟧")
END_MARKER_RE = re.compile(r"⟦e\s*([\d\s]+)⟧")
FOOTER_RE = re.compile(r"^자동차정비산업기사 이론·문제 총정리\s*·\s*\d+\s*$")

OUT_DIR = "data/theory"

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

# 목록·용어 사전형 블록: 줄 합치기 금지 (한 줄 = 한 항목)
NO_MERGE_TYPES = {"용어 풀이", "그림 속 용어"}

# 줄 끝이 문장 종결로 보이는 패턴
SENTENCE_END_RE = re.compile(r"[.?!:。]$|[다요음임함됨됩]$|\)$")
# "입력:" "제어:" — 1~4글자 라벨 + 콜론
LABEL_RE = re.compile(r"^[^\s:：]{1,4}[:：]")
LIST_START_RE = re.compile(r"^(\d+[.)]\s|[-•·]\s|[①②③④⑤⑥⑦⑧⑨⑩]|※|◈|▶)")
CAPTION_GAP = 40.0      # 그림 하단 ~ 캡션 상단 허용 거리(pt)
CAPTION_MAX_LEN = 140   # 캡션으로 볼 최대 길이(글자)
# 캡션인지 판별하는 출처 표식 — 표 셀/도해 라벨과 구분하기 위함
CAPTION_TAG_RE = re.compile(r"교재|Commons|작성|출처|자료")
# 캡션이 다른 줄로 이어지는 조각인지 (끝이 콜론·쉼표·접속 화살표)
CAPTION_FRAGMENT_RE = re.compile(r"[:：,·→›]$")
MERGE_MIN_LEN = 25      # 이보다 짧은 줄은 항목 제목일 가능성이 높아 합치지 않음


#  ` | ` /  ` › ` 같은 화살표 접속어
ARROW_JOIN_RE = re.compile(r"(\||›|→|⟶|➜|▶)$")


def join_text(a: str, b: str) -> str:
    """줄 경계를 이어 붙인다. 한글-한글 경계만 공백을 넣지 않는다."""
    korean = lambda c: "가" <= c <= "힣"
    joiner = "" if (korean(a[-1]) and korean(b[0])) else " "
    return a + joiner + b


def is_item_line(ln: str) -> bool:
    """새 문단으로 시작해야 하는 줄인지 (표 셀·라벨·목록 표식)."""
    return bool(LIST_START_RE.match(ln)) or bool(LABEL_RE.match(ln))


def merge_lines(lines):
    """PDF 칼럼 폭에서 끊긴 줄을 문단으로 복원한다.

    - 목록 표식(1. / • / ①)·짧은 라벨('형식:')로 시작하는 줄은 새 문단
    - 직전 줄이 문장 종결로 끝나지 않으면 이어 붙임
    - 한글-한글 경계는 공백 없이, 그 외 경계는 공백 하나
    - 직전 줄이 화살표로 끝나면 반드시 이어 붙임(다음 줄이 짧아도)
    """
    out = []
    for ln in lines:
        ln = ln.strip()
        if not ln:
            continue
        if out:
            prev = out[-1]
            joins = bool(ARROW_JOIN_RE.search(prev)) or (
                not is_item_line(ln) and not SENTENCE_END_RE.search(prev)
            )
            if joins and (len(prev) >= MERGE_MIN_LEN or ARROW_JOIN_RE.search(prev)):
                out[-1] = join_text(prev, ln)
                continue
        out.append(ln)
    return out


def page_lines(page):
    """캡션 후보용: 줄 단위 bbox 목록."""
    lines = []
    for blk in page.get_text("dict")["blocks"]:
        if blk.get("type") != 0:
            continue
        for ln in blk.get("lines", []):
            text = "".join(s.get("text", "") for s in ln.get("spans", [])).strip()
            if text:
                lines.append({"bbox": ln["bbox"], "text": text})
    return lines


def page_items(page, img_meta):
    """한 페이지의 텍스트 블록과 그림을 y좌표(읽기 순서)로 정렬해 돌려준다."""
    items = []
    for b in page.get_text("blocks"):
        if b[1] > 790:
            continue
        raw = b[4].strip()
        if not raw:
            continue
        items.append({"kind": "text", "y": b[1], "x": b[0], "x1": b[2], "y1": b[3], "raw": raw})

    for img in page.get_images(full=True):
        meta = img_meta.get(img[0])
        if not meta:
            continue
        for r in page.get_image_rects(img[0]):
            items.append(
                {
                    "kind": "image",
                    "y": r.y0,
                    "x": r.x0,
                    "x1": r.x1,
                    "y1": r.y1,
                    "meta": meta,
                }
            )

    items.sort(key=lambda it: (round(it["y"], 1), it["x"]))

    # 캡션 붙이기: 그림 바로 아래(<=CAPTION_GAP)의 짧은 텍스트 블록 하나를 소비
    # 캡션 붙이기: 그림의 왼쪽(x)·아래(y)에 놓인 짧은 줄들을 모은다.
    #   - 표/도해의 "스테이터의 형상(교재)" 같은 왼쪽 캡션도 잡아야 함
    #   - 캡션으로 쓴 줄은 본문 수집에서 제외(_consumed)
    box_pos = {id(it): (it["x"], it["y"]) for it in items}
    for it in items:
        if it["kind"] != "image":
            continue
        ix0 = it["x"]
        iy0 = it["y"]
        iy1 = it["y1"]
        cands = []
        for j, other in enumerate(items):
            if other["kind"] != "text" or "_consumed" in other:
                continue
            ox0, oy0 = box_pos[id(other)]
            oy1 = other["y1"]
            below = (
                -3 <= oy0 - iy1 <= CAPTION_GAP
                and other["x"] < it["x1"] - 3
                and other.get("x1", 0) > it["x"] + 3
            )
            left = oy1 > iy0 and oy0 < iy1 and ox0 < ix0 - 5
            if not (below or left):
                continue
            text = other["raw"].replace("\n", " ").strip()
            if len(text) > CAPTION_MAX_LEN:
                continue
            if text in BLOCK_TYPES or text.startswith("교재"):
                continue
            cands.append(("left" if left else "below", oy0, text, j))
        if not cands:
            continue
        # 왼쪽 캡션 우선. 단 두 조건을 만족해야 한다:
        #   - 그림 상단과 25pt 이내에 평행하게 놓일 것 (도해 측면 라벨 제외)
        #   - 캡션 앞에 본문 태그(교재/Commons/본 총정리 작성/출처)가 있을 것
        left = [
            c
            for c in cands
            if c[0] == "left"
            and abs(box_pos[id(items[c[3]])][1] - iy0) <= 25
            and CAPTION_TAG_RE.search(c[2])
        ]
        below = [c for c in cands if c[0] == "below" and c[3] is not None]
        pick = min(left, key=lambda c: c[1]) if left else (
            min(below, key=lambda c: c[1] - iy1) if below else None
        )
        if pick is None:
            continue
        cap = MARKER_RE.sub("", pick[2]).strip()
        # 다른 줄로 이어지는 조각(콜론·쉼표·화살표로 끝남)은 캡션으로 확정하지 않는다
        if cap and not CAPTION_FRAGMENT_RE.search(cap):
            it["caption"] = cap
        items[pick[3]]["_consumed"] = True
    return items


def main():
    pdf_path = glob.glob("*.pdf")[0]
    doc = pymupdf.open(pdf_path)

    manifest = {}
    if os.path.exists("data/image_manifest.json"):
        with open("data/image_manifest.json", "r", encoding="utf-8") as f:
            manifest = json.load(f)
    img_meta = {im["xref"]: im for lst in manifest.values() for im in lst}

    chapters = []
    sections = {}
    cur_ch = None
    cur_sec = None
    cur_block = None

    def attach_image(it):
        if cur_sec is None:
            return
        meta = it["meta"]
        img = {
            "page": it.get("page", 0),
            "path": meta["path"],
            "width": meta["width"],
            "height": meta["height"],
            "xref": meta["xref"],
        }
        if it.get("caption"):
            img["caption"] = it["caption"]
        cur_sec.setdefault("images", []).append(img)
        cur_sec.setdefault("flow", []).append(
            {"type": "image", "path": meta["path"], "caption": it.get("caption", "")}
        )

    def flush_block():
        nonlocal cur_block
        if cur_sec is not None and cur_block is not None and cur_block["lines"]:
            if cur_block["type"] not in NO_MERGE_TYPES:
                cur_block["lines"] = merge_lines(cur_block["lines"])
            cur_sec["blocks"].append(cur_block)
            cur_sec.setdefault("flow", []).append(
                {"type": "block", "block": len(cur_sec["blocks"]) - 1}
            )
        cur_block = None

    def flush_sec(end_page: int):
        nonlocal cur_sec
        flush_block()
        if cur_sec is not None:
            cur_sec["end_page"] = max(cur_sec["start_page"], end_page)
            seen_paths = set()
            dedup_imgs = []
            for img in cur_sec.get("images", []):
                if img["path"] not in seen_paths:
                    seen_paths.add(img["path"])
                    dedup_imgs.append(img)
            cur_sec["images"] = dedup_imgs
            seen_flow = set()
            flow = []
            for f in cur_sec.get("flow", []):
                if f["type"] == "image":
                    if f["path"] in seen_flow:
                        continue
                    seen_flow.add(f["path"])
                flow.append(f)
            cur_sec["flow"] = flow
            sections[cur_sec["section_id"]] = cur_sec
            if cur_ch is not None and cur_sec["section_id"] not in cur_ch["section_ids"]:
                cur_ch["section_ids"].append(cur_sec["section_id"])
        cur_sec = None

    # Pages 9..449 (0-based 8..449)
    for pno in range(8, 449):
        page_num = pno + 1
        page = doc[pno]

        for it in page_items(page, img_meta):
            if it["kind"] == "image":
                it["page"] = page_num
                attach_image(it)
                continue
            if it.get("_consumed"):
                continue
            raw = it["raw"]
            if FOOTER_RE.match(raw):
                continue

            # Chapter start marker
            cm = CH_MARKER_RE.search(raw)
            if cm:
                flush_sec(page_num - 1)
                ch_id = cm.group(1).replace(" ", "")
                ch_title = MARKER_RE.sub("", raw).strip().replace("\n", " ")
                # Clean leading "N장" if duplicated
                ch_title = re.sub(rf"^{ch_id}장\s*", "", ch_title).strip()
                cur_ch = {
                    "chapter_id": ch_id,
                    "title": ch_title,
                    "start_page": page_num,
                    "section_ids": [],
                }
                chapters.append(cur_ch)
                continue

            # Section start marker
            sm = SEC_MARKER_RE.search(raw)
            if sm:
                c_num = sm.group(1).replace(" ", "")
                s_num = sm.group(2).replace(" ", "")
                sec_id = f"{c_num}-{s_num}"
                title = MARKER_RE.sub("", raw).strip().replace("\n", " ")
                # 마커만 있는 줄이면 제목이 직전 블록 끝에 있다(p.141 말미
                # "ABS에서 확장된 기능들 —" / "ESC·TCS·…·DBC" / "4-8")
                if not title:
                    src = None
                    if cur_block is not None and cur_block["lines"]:
                        src = cur_block["lines"]
                    elif cur_sec is not None and cur_sec["blocks"]:
                        src = cur_sec["blocks"][-1]["lines"]
                    if src:
                        if src[-1].strip() == sec_id:
                            src.pop()
                        tail = []
                        dashed = lambda t: "—" in t or t.endswith("-")
                        while src and len(tail) < 3:
                            last = src[-1]
                            prev = src[-2] if len(src) > 1 else ""
                            if not (dashed(last) or (not tail and dashed(prev))):
                                break
                            tail.insert(0, src.pop())
                        title = " ".join(tail)
                    title = re.sub(r"\s*" + re.escape(sec_id) + r"\s*$", "", title).strip()
                flush_sec(page_num)
                cur_sec = {
                    "section_id": sec_id,
                    "chapter_id": c_num,
                    "title": title,
                    "textbook_ref": "",
                    "start_page": page_num,
                    "end_page": page_num,
                    "blocks": [],
                    "images": [],
                    "flow": [],
                }
                continue

            # Chapter end marker
            if END_MARKER_RE.search(raw):
                flush_sec(page_num - 1)
                continue

            if cur_sec is None:
                continue

            cleaned = MARKER_RE.sub("", raw).strip()
            if not cleaned:
                continue

            if cleaned.startswith("교재\n") or cleaned == "교재":
                cur_sec["textbook_ref"] = cleaned.replace("교재\n", "").replace("\n", " / ").strip()
                continue

            if cleaned == cur_sec["section_id"]:
                continue

            lines = [ln.strip() for ln in cleaned.split("\n") if ln.strip()]
            if not lines:
                continue

            first = lines[0]
            if first in BLOCK_TYPES:
                flush_block()
                cur_block = {"type": first, "lines": lines[1:]}
            elif cur_block is not None and cur_block["type"] == "본문" and len(cur_block["lines"]) == 1 \
                    and cur_block["lines"][0] in BLOCK_TYPES and not LABEL_RE.match(first):
                # 표 셀에서 태그와 내용이 한 블록으로 붙어 나온 경우 (p.11 사례)
                cur_block = {"type": cur_block["lines"][0], "lines": lines}
            else:
                if cur_block is None:
                    cur_block = {"type": "본문", "lines": []}
                cur_block["lines"].extend(lines)

    if cur_sec is not None:
        flush_sec(449)

    os.makedirs(OUT_DIR, exist_ok=True)
    out_path = os.path.join(OUT_DIR, "theory.json")
    with open(out_path, "w", encoding="utf-8") as f:
        json.dump({"chapters": chapters, "sections": sections}, f, ensure_ascii=False)

    # 장별 분할: 모바일 지연 로딩용 (앱은 필요한 장만 받는다)
    total_kb = 0
    for ch in chapters:
        cid = ch["chapter_id"]
        ch_secs = {sid: sections[sid] for sid in ch["section_ids"] if sid in sections}
        ch_path = os.path.join(OUT_DIR, f"ch{cid}.json")
        with open(ch_path, "w", encoding="utf-8") as f:
            json.dump({"chapters": [ch], "sections": ch_secs}, f, ensure_ascii=False)
        total_kb += os.path.getsize(ch_path) / 1024

    index_path = os.path.join(OUT_DIR, "theory_index.json")
    with open(index_path, "w", encoding="utf-8") as f:
        json.dump(
            {
                "chapter_count": len(chapters),
                "section_count": len(sections),
                "chapters": [
                    {
                        "chapter_id": ch["chapter_id"],
                        "title": ch["title"],
                        "start_page": ch["start_page"],
                        "file": f"data/theory/ch{ch['chapter_id']}.json",
                        "sections": [
                            {
                                "section_id": sid,
                                "title": sections[sid]["title"],
                                "start_page": sections[sid]["start_page"],
                                "end_page": sections[sid]["end_page"],
                            }
                            for sid in ch["section_ids"]
                            if sid in sections
                        ],
                    }
                    for ch in chapters
                ],
            },
            f,
            ensure_ascii=False,
            separators=(",", ":"),
        )

    # 용어집: summary.json의 glossary(정확한 term/definition)를 절별로 붙인다.
    # theory.json의 '용어 풀이' 블록은 2~3단 표라 자동 구조화 품질이 낮아 그대로 두고,
    # 이미 검수된 glossary를 절 단위 사전으로 제공한다.
    glossary_secs = {}
    glossary_path = "data/summary.json"
    if os.path.exists(glossary_path):
        with open(glossary_path, "r", encoding="utf-8") as f:
            glossary = json.load(f).get("glossary", [])
        for item in glossary:
            for sid in item.get("section_ids", []):
                if sid in sections:
                    glossary_secs.setdefault(sid, []).append(
                        {"term": item["term"], "definition": item["definition"]}
                    )
        for sid, arr in glossary_secs.items():
            sections[sid]["glossary"] = arr
        # 장별 파일을 용어집 포함해 다시 쓴다
        for ch in chapters:
            cid = ch["chapter_id"]
            ch_secs = {sid: sections[sid] for sid in ch["section_ids"] if sid in sections}
            with open(os.path.join(OUT_DIR, f"ch{cid}.json"), "w", encoding="utf-8") as f:
                json.dump({"chapters": [ch], "sections": ch_secs}, f, ensure_ascii=False)
        with open(out_path, "w", encoding="utf-8") as f:
            json.dump({"chapters": chapters, "sections": sections}, f, ensure_ascii=False)
        print(
            f"Glossary -> {len(glossary)} terms attached to {len(glossary_secs)} sections "
            f"({sum(len(v) for v in glossary_secs.values())} links)"
        )

    print(
        f"Built {len(chapters)} chapters, {len(sections)} sections -> {out_path} "
        f"({os.path.getsize(out_path)/1024:.1f} KB, compact)"
    )
    print(f"Split -> {OUT_DIR}/ch*.json ({len(chapters)} files, {total_kb:.1f} KB total)")
    print(f"Index -> {index_path} ({os.path.getsize(index_path)/1024:.1f} KB)")


if __name__ == "__main__":
    main()
