#!/usr/bin/env python3
"""Step 2: Parse all 5 Mock Exams (300 questions) into data/questions.json."""

import glob
import json
import os
import re
import pymupdf

CIRCLED = {"①": 1, "②": 2, "③": 3, "④": 4}
MARKER_RE = re.compile(r"⟦[^⟧]+⟧")
FOOTER_RE = re.compile(r"^자동차정비산업기사 이론·문제 총정리\s*·\s*\d+\s*$")

# (exam_no, q_start_1based, q_end_1based_exclusive, a_start_1based, a_end_1based_exclusive)
EXAM_RANGES = [
    (1, 451, 457, 457, 463),
    (2, 463, 469, 469, 475),
    (3, 475, 481, 481, 487),
    (4, 487, 493, 493, 498),
    (5, 498, 504, 504, 510),
]


def normalize_text(text: str) -> str:
    text = MARKER_RE.sub("", text)
    text = text.replace("\r", "")
    return text.strip()


def extract_questions(doc: pymupdf.Document, start_1based: int, end_1based: int):
    col_lines = []
    start_pno = start_1based - 1
    end_pno = end_1based - 1
    for pno in range(start_pno, end_pno):
        page = doc[pno]
        mid_x = page.rect.width / 2.0
        blocks = page.get_text("blocks")
        left, right = [], []
        for x0, y0, x1, y1, txt, *_ in blocks:
            if y0 > 790:
                continue
            cleaned = normalize_text(txt)
            if not cleaned or FOOTER_RE.match(cleaned):
                continue
            if pno == start_pno and y0 < 135:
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


def extract_answers(doc: pymupdf.Document, start_1based: int, end_1based: int):
    lines = []
    start_pno = start_1based - 1
    end_pno = end_1based - 1
    for pno in range(start_pno, end_pno):
        page = doc[pno]
        blocks = sorted(page.get_text("blocks"), key=lambda b: (round(b[1], 1), b[0]))
        for x0, y0, x1, y1, txt, *_ in blocks:
            if y0 > 790:
                continue
            cleaned = normalize_text(txt)
            if not cleaned or FOOTER_RE.match(cleaned):
                continue
            if pno == start_pno and y0 < 290:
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

    all_questions = []
    issues = []

    for exam_no, qs, qe, as_, ae in EXAM_RANGES:
        questions = extract_questions(doc, qs, qe)
        answers = extract_answers(doc, as_, ae)
        if len(questions) != 60:
            issues.append(f"Exam {exam_no}: expected 60 questions, got {len(questions)}")

        for q in questions:
            q_no = q["q_no"]
            ans = answers.get(q_no)
            if not ans:
                issues.append(f"Exam {exam_no} Q{q_no}: missing answer")
                continue
            if len(q["choices"]) != 4:
                issues.append(f"Exam {exam_no} Q{q_no}: expected 4 choices, got {len(q['choices'])}")
            if ans["answer"] not in (1, 2, 3, 4):
                issues.append(f"Exam {exam_no} Q{q_no}: invalid answer {ans['answer']}")
            if not ans["section_id"]:
                issues.append(f"Exam {exam_no} Q{q_no}: missing section_id")

            chap_id = ans["section_id"].split("-")[0] if ans["section_id"] else ""
            all_questions.append({
                "id": f"exam{exam_no}-q{q_no:02d}",
                "exam_no": exam_no,
                "q_no": q_no,
                "chapter_id": chap_id,
                "question": q["question"],
                "choices": q["choices"],
                "answer": ans["answer"],
                "explanation": ans["explanation"],
                "section_id": ans["section_id"],
                "section_ref": ans["section_ref"],
                "ref_page": ans["ref_page"],
            })

    os.makedirs("data", exist_ok=True)
    out_path = "data/questions.json"
    with open(out_path, "w", encoding="utf-8") as f:
        json.dump(all_questions, f, ensure_ascii=False, indent=2)

    size_kb = os.path.getsize(out_path) / 1024
    print(f"Built {len(all_questions)} questions -> {out_path} ({size_kb:.1f} KB)")
    print(f"Issues ({len(issues)}):", issues[:20])


if __name__ == "__main__":
    main()
