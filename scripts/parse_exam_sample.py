#!/usr/bin/env python3
"""Step 1: Parse Mock Exam 1 (p.451~462) from the PDF and validate schema."""

import glob
import json
import os
import re
import pymupdf

CIRCLED = {"①": 1, "②": 2, "③": 3, "④": 4}
MARKER_RE = re.compile(r"⟦[^⟧]+⟧")
FOOTER_RE = re.compile(r"^자동차정비산업기사 이론·문제 총정리\s*·\s*\d+\s*$")


def normalize_text(text: str) -> str:
    """Clean PDF extraction artifacts while preserving technical symbols."""
    text = MARKER_RE.sub("", text)
    # Normalize common whitespace/newlines
    text = text.replace("\r", "")
    return text.strip()


def extract_exam1_questions(doc: pymupdf.Document, start_pno: int = 450, end_pno: int = 456):
    """Extract questions 1..60 from 2-column exam pages (1-based p.451..456)."""
    col_lines = []
    for pno in range(start_pno, end_pno):
        page = doc[pno]
        mid_x = page.rect.width / 2.0
        blocks = page.get_text("blocks")
        # Separate into left and right columns, sort each by y0
        left, right = [], []
        for x0, y0, x1, y1, txt, *_ in blocks:
            if y0 > 790:  # footer
                continue
            cleaned = normalize_text(txt)
            if not cleaned or FOOTER_RE.match(cleaned):
                continue
            if pno == start_pno and y0 < 135:  # header on first page
                continue
            if x0 < mid_x - 10:
                left.append((y0, cleaned))
            else:
                right.append((y0, cleaned))
        left.sort(key=lambda b: b[0])
        right.sort(key=lambda b: b[0])
        for _, txt in left + right:
            for line in txt.split("\n"):
                line = line.strip()
                if line:
                    col_lines.append(line)

    questions = []
    cur = None
    in_choices = False
    q_start_re = re.compile(r"^(\d{1,2})\.\s+(.*)$")
    choice_re = re.compile(r"^([①②③④])\s*(.*)$")

    for line in col_lines:
        qm = q_start_re.match(line)
        if qm:
            q_num = int(qm.group(1))
            if cur is not None:
                questions.append(cur)
            cur = {
                "q_no": q_num,
                "question": qm.group(2).strip(),
                "choices": [],
            }
            in_choices = False
            continue

        if cur is None:
            continue

        cm = choice_re.match(line)
        if cm:
            in_choices = True
            cur["choices"].append(cm.group(2).strip())
        elif in_choices and cur["choices"]:
            cur["choices"][-1] += " " + line
        else:
            cur["question"] += " " + line

    if cur is not None:
        questions.append(cur)

    return questions


def extract_exam1_answers(doc: pymupdf.Document, start_pno: int = 456, end_pno: int = 462):
    """Extract answers, explanations, and §section_id from answer pages (1-based p.457..462)."""
    lines = []
    for pno in range(start_pno, end_pno):
        page = doc[pno]
        blocks = sorted(page.get_text("blocks"), key=lambda b: (round(b[1], 1), b[0]))
        for x0, y0, x1, y1, txt, *_ in blocks:
            if y0 > 790:
                continue
            cleaned = normalize_text(txt)
            if not cleaned or FOOTER_RE.match(cleaned):
                continue
            if pno == start_pno and y0 < 290:  # skip title & quick answer grid
                continue
            for line in cleaned.split("\n"):
                line = line.strip()
                if line:
                    lines.append(line)

    answers = {}
    cur_no = None
    cur_ans = None
    cur_exp_lines = []
    cur_sec_id = None
    cur_sec_ref = None
    cur_ref_page = None

    item_re = re.compile(r"^(\d{1,2})번$")
    ans_re = re.compile(r"^정답\s+([①②③④])$")
    sec_re = re.compile(r"^§(\d+-\d+)\s+(.+?)\s*·\s*p\.(\d+)$")

    def flush():
        if cur_no is not None:
            answers[cur_no] = {
                "answer": cur_ans,
                "explanation": " ".join(cur_exp_lines).strip(),
                "section_id": cur_sec_id,
                "section_ref": cur_sec_ref,
                "ref_page": cur_ref_page,
            }

    for line in lines:
        im = item_re.match(line)
        if im:
            flush()
            cur_no = int(im.group(1))
            cur_ans = None
            cur_exp_lines = []
            cur_sec_id = None
            cur_sec_ref = None
            cur_ref_page = None
            continue

        if cur_no is None:
            continue

        am = ans_re.match(line)
        if am and cur_ans is None:
            cur_ans = CIRCLED[am.group(1)]
            continue

        sm = sec_re.match(line)
        if sm:
            cur_sec_id = sm.group(1)
            cur_sec_ref = line
            cur_ref_page = int(sm.group(3))
            continue

        cur_exp_lines.append(line)

    flush()
    return answers


def main():
    pdf_path = glob.glob("*.pdf")[0]
    doc = pymupdf.open(pdf_path)

    questions = extract_exam1_questions(doc)
    answers = extract_exam1_answers(doc)

    merged = []
    issues = []
    for q in questions:
        q_no = q["q_no"]
        ans = answers.get(q_no)
        if not ans:
            issues.append(f"Q{q_no}: missing answer")
            continue
        if len(q["choices"]) != 4:
            issues.append(f"Q{q_no}: expected 4 choices, got {len(q['choices'])}")
        if not ans["section_id"]:
            issues.append(f"Q{q_no}: missing section_id")

        merged.append({
            "id": f"exam1-q{q_no:02d}",
            "exam_no": 1,
            "q_no": q_no,
            "question": q["question"],
            "choices": q["choices"],
            "answer": ans["answer"],
            "explanation": ans["explanation"],
            "section_id": ans["section_id"],
            "section_ref": ans["section_ref"],
            "ref_page": ans["ref_page"],
        })

    os.makedirs("data", exist_ok=True)
    out_path = "data/sample_exam1.json"
    with open(out_path, "w", encoding="utf-8") as f:
        json.dump(merged, f, ensure_ascii=False, indent=2)

    print(f"Extracted {len(merged)} questions -> {out_path}")
    print(f"Issues ({len(issues)}):", issues[:10])
    if merged:
        print("Sample Q1:", json.dumps(merged[0], ensure_ascii=False, indent=2))
        print("Sample Q60:", json.dumps(merged[-1], ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
