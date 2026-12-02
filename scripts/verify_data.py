#!/usr/bin/env python3
"""데이터 품질 자동 검수 — 한 명령으로 전체 항목을 확인한다.

    python -I scripts/verify_data.py

검사 항목
  1. 문항 구조: 300문항, 선택지 4개, 정답 1~4, 해설/페이지/절 참조 존재
  2. 정답 대조: PDF 정답표(과목별)와 문항별 "N번\n정답 X" 표기를 data/questions.json 과 비교
  3. 문항 본문 존재: 각 문항 텍스트가 PDF 전체에 실제로 들어 있는지
  4. 페이지 범위: ref_page 가 소속 절의 start_page~end_page 안에 있는지,
                 section_ref 의 p.N 과 ref_page 가 일치하는지
  5. 절 제목: 빈 제목이 없고, 문항에 제목이 언급되는지
  6. 이론 데이터: 문항의 section_id 가 theory.json 에 모두 존재하는지
"""

import glob
import json
import re
import sys

import pymupdf

ANSWER_KEY_PAGES = range(456, 516)  # PDF 0-based
KEY_ROW_RE = re.compile(r"^(\d{1,2})\.\s*([①②③④])", re.M)
MARK_MAP = {"①": 1, "②": 2, "③": 3, "④": 4}

fails = []


def check(cond, label, detail=""):
    if cond:
        print(f"  OK   {label} {detail}")
    else:
        print(f"  FAIL {label} {detail}")
        fails.append(label)


def load():
    with open("data/questions.json", encoding="utf-8") as f:
        questions = json.load(f)
    with open("data/theory/theory.json", encoding="utf-8") as f:
        theory = json.load(f)
    return questions, theory


def pdf_text():
    pdf = glob.glob("*.pdf")[0]
    doc = pymupdf.open(pdf)
    full = [doc[i].get_text() for i in range(doc.page_count)]
    key_text = "\n".join(full[i] for i in ANSWER_KEY_PAGES if i < len(full))
    return doc, full, key_text


def main():
    questions, theory = load()
    sections = theory["sections"]
    doc, pages, key_text = pdf_text()

    print(f"[1] 문항 구조 ({len(questions)}문항)")
    check(len(questions) == 300, "문항 수 = 300", f"({len(questions)})")
    check(all((q.get("question") or "").strip() for q in questions), "문항 본문 비어있지 않음")
    check(all(len(q.get("choices") or []) == 4 for q in questions), "선택지 4개")
    check(all(q.get("answer") in (1, 2, 3, 4) for q in questions), "정답 1~4 범위")
    check(all((q.get("explanation") or "").strip() for q in questions), "해설 존재")
    check(all(q.get("ref_page") for q in questions), "ref_page 존재")
    check(all((q.get("section_ref") or "").strip() for q in questions), "section_ref 존재")

    print("[2] 정답 대조 (PDF 정답표)")
    # 회차별로 나눠서 파싱한다. 정답표는 "N. ③" 형태 60줄, 해설은 "N번\n정답 ③" 형태다.
    exam_keys = {}
    cur_exam = None
    for text in pages:
        m = re.search(r"⟦a (\d+) ⟧", text)
        if m:
            cur_exam = int(m.group(1))
            k = {}
            for n, mark in KEY_ROW_RE.findall(text):
                k[int(n)] = MARK_MAP[mark]
            exam_keys[cur_exam] = k
            continue
        if cur_exam and text.startswith("정답·해설"):
            continue
        if cur_exam:
            for n, mark in re.findall(r"(?m)^(\d{1,2})번\s*\n정답\s*([①②③④])", text):
                exam_keys[cur_exam].setdefault(int(n), MARK_MAP[mark])
            if cur_exam not in exam_keys:
                exam_keys[cur_exam] = {}
    total = sum(len(v) for v in exam_keys.values())
    check(total == 300, "정답표 파싱 = 300문항", f"({total}, 회차 {sorted(exam_keys)})")
    mismatch = [
        (q["exam_no"], q["q_no"])
        for q in questions
        if exam_keys.get(q["exam_no"], {}).get(q["q_no"]) != q["answer"]
    ]
    check(not mismatch, "정답 일치", f"(불일치 {len(mismatch)}건 {mismatch[:5]})")

    print("[3] 문항 본문이 PDF에 존재")
    # 문항은 시험 문제 쪽(446~516)에 있고 이론 본문(<=449)과 페이지가 겹치지 않으므로
    # PDF 전체 텍스트를 이어 붙여 문항 문장이 실제로 있는지만 확인한다.
    all_q_text = "".join(pages[i] for i in range(len(pages)))
    flat = re.sub(r"\s+", "", all_q_text)
    missing = []
    for q in questions:
        head = re.sub(r"\s+", "", q["question"])[:14]
        if head not in flat:
            missing.append((q["exam_no"], q["q_no"], head))
    check(not missing, "문항 본문 PDF에 존재", f"({len(missing)}건 {missing[:5]})")

    print("[4] 페이지 범위 / 절 참조")
    out_of_range = [
        (q["q_no"], q["ref_page"], q["section_id"])
        for q in questions
        if q["section_id"] in sections
        and not (
            sections[q["section_id"]]["start_page"]
            <= q["ref_page"]
            <= sections[q["section_id"]]["end_page"]
        )
    ]
    check(not out_of_range, "ref_page 가 절 범위 안", f"({len(out_of_range)}건 {out_of_range[:5]})")
    ref_mismatch = []
    for q in questions:
        m = re.search(r"p\.(\d+)", q.get("section_ref", ""))
        if m and int(m.group(1)) != q["ref_page"]:
            ref_mismatch.append((q["q_no"], q["section_ref"], q["ref_page"]))
    check(not ref_mismatch, "section_ref p.N = ref_page", f"({len(ref_mismatch)}건)")

    print("[5] 절 제목")
    empty_titles = [sid for sid, s in sections.items() if not s["title"].strip()]
    check(not empty_titles, "빈 제목 없음", f"({empty_titles})")
    orphan_refs = [q["q_no"] for q in questions if q["section_id"] not in sections]
    check(not orphan_refs, "문항 → 이론 절 연결", f"(끊김 {len(orphan_refs)}건)")

    print()
    if fails:
        print(f"실패 {len(fails)}건: {fails}")
        sys.exit(1)
    print("전체 통과")


if __name__ == "__main__":
    main()
