(() => {
  'use strict';

  const STORAGE_KEY = 'auto_mech_cbt_v1';
  // 저장/백업 파일 스키마 버전. 필드를 늘릴 때는 SCHEMA_VERSION 을 올리고
  // normalizeProgress() 에 마이그레이션 단계를 추가한다. (PROGRESS_SCHEMA.md 참고)
  const SCHEMA_VERSION = 2;
  const CIRCLED = ['①', '②', '③', '④'];

  const state = {
    questions: [],
    theory: { chapters: [], sections: {} },
    summary: { chapter_summaries: [], key_numbers: [], glossary: [] },
    activeTab: 'home',
    // User progress persisted in localStorage
    progress: normalizeProgress(null), // 스키마 정규화 결과 (아래 normalizeProgress 참고)
    // CBT Exam session
    exam: {
      examNo: 1,
      started: false,
      submitted: false,
      currentIdx: 0,
      answers: {},      // { [qId]: 1..4 }
      flagged: {},      // { [qId]: true }
      omrFilter: 'all', // 'all' | 'unanswered' | 'flagged'
      pdfPage: 1,
      pdfQ: null,       // 지금 오른쪽 패널이 보여주고 있는 문항 id
      pdfMode: 'pdf',   // 'pdf' = 문제 페이지, 'explain' = 정답·해설 페이지
      secondsLeft: 3600,
      timerId: null,
    },
    // Practice mode
    practice: {
      mode: 'chapter',  // 'chapter' | 'wrong' | 'bookmark'
      chapterId: '1',
      list: [],
      currentIdx: 0,
      sessionAnswers: {}, // { [qId]: 1..4 }
    },
    // Theory mode
    theoryView: {
      chapterId: '1',
      sectionId: '1-1',
      search: '',
      mode: 'pdf', // 'pdf' | 'text'
    },
    // Summary mode
    summaryView: {
      subTab: 'numbers', // 'numbers' | 'chapters' | 'glossary'
      category: '전체',
      search: '',
      revealAll: false,
    },
    pdfPage: 1,
    theoryPdfChapter: '1',
    pdfReturnTab: null,
    drawerSectionId: null,
    drawerStartPage: 1,
    drawerViewMode: 'pdf', // 'pdf' | 'text'
  };

  // ---------- Persistence ----------
  // progress 스키마 정규화 + 마이그레이션.
  // v1: attempts/ wrongIds/ bookmarks/ examHistory/
  // v2: + version, + attempts[qId].srs { due, interval, ease, streak, lapses }
  //     due/interval = 일 단위, ease = SM-2 계수(기본 2.5), streak = 연속 정답, lapses = 틀린 횟수
  // 알 수 없는 필드는 버리지 않고 그대로 둔다(상위 버전 백업을 열어도 새 필드가 보존됨).
  function normalizeProgress(src) {
    const p = src && typeof src === 'object' && !Array.isArray(src) ? src : {};
    const out = {
      version: SCHEMA_VERSION,
      attempts: {},
      wrongIds: {},
      bookmarks: {},
      examHistory: {},
    };
    const attempts = p.attempts && typeof p.attempts === 'object' ? p.attempts : {};
    Object.keys(attempts).forEach((qId) => {
      const a = attempts[qId];
      if (!a || typeof a !== 'object') return;
      const srs = a.srs && typeof a.srs === 'object' ? a.srs : {};
      out.attempts[qId] = {
        ...a,
        selected: a.selected,
        correct: !!a.correct,
        ts: Number(a.ts) || 0,
        srs: {
          ...srs,
          due: Number.isFinite(srs.due) ? srs.due : 0,
          interval: Number.isFinite(srs.interval) ? srs.interval : 0,
          ease: Number.isFinite(srs.ease) ? srs.ease : 2.5,
          streak: Number.isFinite(srs.streak) ? srs.streak : 0,
          lapses: Number.isFinite(srs.lapses) ? srs.lapses : 0,
        },
      };
    });
    if (p.wrongIds && typeof p.wrongIds === 'object') {
      Object.keys(p.wrongIds).forEach((qId) => { if (p.wrongIds[qId]) out.wrongIds[qId] = true; });
    }
    if (p.bookmarks && typeof p.bookmarks === 'object') {
      Object.keys(p.bookmarks).forEach((qId) => { if (p.bookmarks[qId]) out.bookmarks[qId] = true; });
    }
    if (p.examHistory && typeof p.examHistory === 'object') {
      Object.keys(p.examHistory).forEach((no) => {
        const h = p.examHistory[no];
        if (h && typeof h === 'object') out.examHistory[no] = h;
      });
    }
    // 모르는 최상위 필드는 보존
    Object.keys(p).forEach((k) => {
      if (!(k in out)) out[k] = p[k];
    });
    return out;
  }

  function loadProgress() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        state.progress = normalizeProgress(parsed);
        // 구버전 저장본은 즉시 새 스키마로 덮어써 조용한 마이그레이션을 마친다
        if (!parsed || parsed.version !== SCHEMA_VERSION) saveProgress();
      }
    } catch (e) {
      console.warn('Failed to load progress:', e);
    }
  }

  function saveProgress() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state.progress));
    } catch (e) {
      console.warn('Failed to save progress:', e);
    }
    updateHeaderProgress();
  }

  function recordAttempt(q, selected) {
    const isCorrect = selected === q.answer;
    const prev = state.progress.attempts[q.id] || {};
    // srs(복습 일정)는 여기서 계산하지 않는다. 필드만 보존해 두고 스케줄링은 SRS 기능에서 담당.
    state.progress.attempts[q.id] = {
      ...prev,
      selected,
      correct: isCorrect,
      ts: Date.now(),
      srs: prev.srs || { due: 0, interval: 0, ease: 2.5, streak: 0, lapses: 0 },
    };
    if (isCorrect) {
      delete state.progress.wrongIds[q.id];
    } else {
      state.progress.wrongIds[q.id] = true;
    }
    saveProgress();
  }

  function toggleBookmark(qId) {
    if (state.progress.bookmarks[qId]) {
      delete state.progress.bookmarks[qId];
    } else {
      state.progress.bookmarks[qId] = true;
    }
    saveProgress();
  }

  function exportBackup() {
    const payload = {
      app: 'auto-mech-cbt',
      version: SCHEMA_VERSION,
      exportedAt: new Date().toISOString(),
      progress: state.progress,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `학습기록_백업_${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }

  function importBackup(file) {
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(reader.result);
        // v1 백업은 progress 필드가 최상위에 바로 있는 형태였다: JSON.parse(...) || parsed
        const prog = parsed.progress || parsed;
        if (!prog || typeof prog !== 'object' || !prog.attempts) {
          alert('올바른 학습기록 백업 JSON 파일이 아닙니다.');
          return;
        }
        state.progress = normalizeProgress(prog);
        saveProgress();
        alert('학습 기록을 성공적으로 복원했습니다.');
        render();
      } catch (e) {
        alert('JSON 파일을 읽는 중 오류가 발생했습니다.');
      }
    };
    reader.readAsText(file);
  }

  // ---------- Helpers ----------
  function showDataError(err) {
    const main = document.getElementById('app-main');
    if (!main) return;
    main.innerHTML = `
      <div class="max-w-lg mx-auto rounded-2xl border border-rose-200 bg-rose-50 p-6 text-center text-rose-900">
        <h2 class="font-bold text-base mb-1">데이터 로드 실패</h2>
        <p class="text-xs leading-relaxed">${esc((err && err.message) || String(err))}</p>
      </div>`;
  }

  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function formatTime(sec) {
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }

  function getExamQuestions(examNo) {
    return state.questions.filter((q) => q.exam_no === examNo);
  }

  function updateHeaderProgress() {
    const el = document.getElementById('header-progress');
    if (!el) return;
    const solved = Object.keys(state.progress.attempts).length;
    const wrong = Object.keys(state.progress.wrongIds).length;
    el.textContent = `진도 ${solved}/${state.questions.length} · 오답 ${wrong}`;
  }

  // ---------- Theory Slide-Over Drawer (Actual PDF Page Viewer) ----------
  function renderDrawerBody() {
    const sec = state.theory.sections[state.drawerSectionId];
    const p = Math.max(1, Math.min(528, Number(state.drawerStartPage) || (sec ? sec.start_page : 1) || 1));
    const rangeTxt = sec ? `이론 범위: ${sec.start_page}~${sec.end_page}쪽` : '';

    const navHtml = `
      <div class="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-100">
        <div class="flex items-center gap-2">
          <button type="button" data-drawer-page="${Math.max(1, p - 1)}"
            class="px-2.5 py-1 rounded-lg border border-slate-200 text-xs font-semibold text-slate-700 hover:bg-slate-100">◀ 이전</button>
          <span class="px-2.5 py-1 rounded-lg bg-blue-50 text-blue-800 text-xs font-bold">PDF ${p}쪽</span>
          <button type="button" data-drawer-page="${Math.min(528, p + 1)}"
            class="px-2.5 py-1 rounded-lg border border-slate-200 text-xs font-semibold text-slate-700 hover:bg-slate-100">다음 ▶</button>
          ${rangeTxt ? `<span class="text-xs text-slate-500 hidden sm:inline">(${esc(rangeTxt)})</span>` : ''}
        </div>
        <a href="book.pdf#page=${p}" target="_blank" rel="noopener"
          class="px-2.5 py-1 rounded-lg border border-slate-200 text-xs font-semibold text-slate-600 hover:bg-slate-50">
          새 탭에서 열기 ↗
        </a>
      </div>
    `;
    // 장 안의 단원을 한 번에 보여주고, 누르면 그 단원 첫 쪽으로 바로 이동한다
    const chips = secsOfChapter(state.drawerSectionId).map((x) => `
      <button type="button" data-drawer-sec="${esc(x.section_id)}"
        class="px-2 py-0.5 rounded text-[11px] font-semibold border ${x.section_id === state.drawerSectionId ? 'bg-blue-600 text-white border-blue-600' : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'}">
        §${esc(x.section_id)} <span class="opacity-70">${x.start_page}p</span>
      </button>`).join('');
    const chipHtml = chips ? `<div class="rounded-xl border border-slate-200 bg-white p-2 space-y-1">
        <div class="text-[11px] font-bold text-slate-500">단원 바로가기 · ${sec ? esc(sec.start_page) + '~' + esc(sec.end_page) + 'p' : ''}</div>
        <div class="flex flex-wrap gap-1">${chips}</div>
      </div>` : '';

    const contentHtml = `<iframe src="book.pdf#page=${p}&zoom=page-fit" class="w-full h-[74vh] min-h-[480px] rounded-xl border border-slate-200 bg-white" title="실제 PDF ${p}쪽"></iframe>`;

    document.getElementById('drawer-body').innerHTML = `<div class="space-y-3">${navHtml}${chipHtml}${contentHtml}</div>`;
  }

  function openTheoryDrawer(sectionId, targetPage = null) {
    const sec = state.theory.sections[sectionId];
    if (!sec) {
      alert(`§${sectionId} 이론 데이터를 찾을 수 없습니다.`);
      return;
    }
    state.drawerSectionId = sectionId;
    state.drawerStartPage = Number(targetPage) || sec.start_page || 1;
    document.getElementById('drawer-sec-badge').textContent = `§${sec.section_id}`;
    document.getElementById('drawer-page-badge').textContent = `교재 ${sec.start_page}~${sec.end_page}p`;
    document.getElementById('drawer-title').textContent = sec.title;
    document.getElementById('drawer-ref').textContent = sec.textbook_ref || '';
    renderDrawerBody();

    const drawer = document.getElementById('theory-drawer');
    const backdrop = document.getElementById('drawer-backdrop');
    const panel = document.getElementById('drawer-panel');
    drawer.classList.remove('hidden');
    drawer.setAttribute('aria-hidden', 'false');
    requestAnimationFrame(() => {
      backdrop.classList.remove('opacity-0');
      panel.classList.add('is-open');
    });
  }

  function closeTheoryDrawer() {
    const drawer = document.getElementById('theory-drawer');
    const backdrop = document.getElementById('drawer-backdrop');
    const panel = document.getElementById('drawer-panel');
    backdrop.classList.add('opacity-0');
    panel.classList.remove('is-open');
    setTimeout(() => {
      drawer.classList.add('hidden');
      drawer.setAttribute('aria-hidden', 'true');
    }, 220);
  }

  function openImageModal(src) {
    const modal = document.getElementById('image-modal');
    document.getElementById('image-modal-img').src = src;
    modal.classList.remove('hidden');
  }

  function closeImageModal() {
    document.getElementById('image-modal').classList.add('hidden');
  }

  function blockStyle(type) {
    switch (type) {
      case '핵심 한눈에':
        return 'bg-blue-50/80 border-blue-200 text-blue-950';
      case '시험 포인트':
        return 'bg-amber-50/80 border-amber-200 text-amber-950';
      case '주의':
        return 'bg-rose-50/80 border-rose-200 text-rose-950';
      case '용어 풀이':
        return 'bg-slate-100 border-slate-200 text-slate-800';
      case '연계':
      case '보충':
        return 'bg-emerald-50/70 border-emerald-200 text-emerald-950';
      default:
        return 'bg-white border-slate-200 text-slate-800';
    }
  }

  function imageFigure(img) {
    const cap = img.caption ? esc(img.caption) : '';
    return `
      <figure class="rounded-xl border border-slate-200 bg-white overflow-hidden">
        <button type="button" data-zoom-src="${esc(img.path)}" class="group block w-full">
          <img src="${esc(img.path)}" loading="lazy" alt="p.${esc(String(img.page))} 도해"
               class="w-full max-h-[420px] object-contain bg-white p-2 group-hover:scale-[1.01] transition" />
        </button>
        <figcaption class="px-3 py-2 border-t border-slate-100 bg-slate-50">
          ${cap ? `<span class="block text-xs text-slate-700 leading-snug">${cap}</span>` : ''}
          <span class="block text-[11px] text-slate-400 mt-0.5">p.${esc(String(img.page))}${cap ? '' : ' 도해'} · 클릭하여 확대</span>
        </figcaption>
      </figure>
    `;
  }

  function blockCard(b) {
    const cls = blockStyle(b.type);
    const linesHtml = b.lines.map((ln) => `<p class="mb-1.5 last:mb-0">${esc(ln)}</p>`).join('');
    return `
      <div class="rounded-xl border p-4 ${cls}">
        <div class="text-xs font-bold uppercase tracking-wider mb-2 opacity-80">${esc(b.type)}</div>
        <div class="text-sm leading-relaxed">${linesHtml}</div>
      </div>
    `;
  }

  function glossaryCard(terms) {
    return `
      <section class="rounded-xl border border-indigo-200 bg-indigo-50/60 p-4">
        <div class="text-xs font-bold text-indigo-900 mb-2">📘 이 단원 용어 사전 <span class="font-normal text-indigo-700">(${terms.length}개)</span></div>
        <dl class="grid gap-2 sm:grid-cols-2">
          ${terms
            .map(
              (t) => `
            <div class="rounded-lg bg-white/80 border border-indigo-100 px-3 py-2">
              <dt class="text-xs font-bold text-slate-900">${esc(t.term)}</dt>
              <dd class="text-xs text-slate-600 leading-snug mt-0.5">${esc(t.definition)}</dd>
            </div>`
            )
            .join('')}
        </dl>
      </section>
    `;
  }

  function renderSectionContent(sec) {
    const blocks = sec.blocks || [];
    const images = sec.images || [];
    const byPath = new Map(images.map((im) => [im.path, im]));

    // flow: 원서 읽기 순서(텍스트 ↔ 그림). 없으면 블록 → 이미지 순서로 대체
    const flow = sec.flow && sec.flow.length
      ? sec.flow
      : [
          ...blocks.map((_, i) => ({ type: 'block', block: i })),
          ...images.map((im) => ({ type: 'image', path: im.path })),
        ];

    const seenImg = new Set();
    const body = flow
      .map((f) => {
        if (f.type === 'image') {
          if (seenImg.has(f.path)) return '';
          seenImg.add(f.path);
          const im = byPath.get(f.path) || { path: f.path, caption: f.caption || '', page: '' };
          return imageFigure(im);
        }
        const b = blocks[f.block];
        return b ? blockCard(b) : '';
      })
      .join('');

    const terms = sec.glossary || [];
    return body + (terms.length ? glossaryCard(terms) : '');
  }

  // 절 하나를 그리려면 그 장 데이터가 필요하다 → 로드 후 재렌더
  async function ensureForRender() {
    const needed = [];
    if (state.activeTab === 'practice' || state.activeTab === 'theory') {
      needed.push(state.theoryView.sectionId);
    }
    if (state.activeTab === 'practice' && state.practice.currentIdx >= 0) {
      const q = state.questions[state.practice.currentIdx];
      if (q && q.section_id) needed.push(q.section_id);
    }
    if (!needed.length) return false;
    let loaded = false;
    for (const sid of needed.filter(Boolean)) {
      const sec = state.theory.sections[sid];
      if (sec && sec._stub) {
        await ensureSection(sid);
        loaded = true;
      }
    }
    return loaded;
  }

  // ---------- Navigation ----------
  function setTab(tab) {
    state.activeTab = tab;
    document.querySelectorAll('.nav-btn').forEach((btn) => {
      const active = btn.dataset.tab === tab;
      btn.classList.toggle('bg-blue-600', active);
      btn.classList.toggle('text-white', active);
      btn.classList.toggle('text-slate-600', !active);
      btn.classList.toggle('hover:bg-slate-100', !active);
    });
    render();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  // ---------- Render: Home Dashboard ----------
  function renderHome() {
    const total = state.questions.length;
    const attempts = Object.values(state.progress.attempts);
    const solved = attempts.length;
    const correctCount = attempts.filter((a) => a.correct).length;
    const wrongCount = Object.keys(state.progress.wrongIds).length;
    const bookmarkCount = Object.keys(state.progress.bookmarks).length;
    const accuracy = solved ? Math.round((correctCount / solved) * 100) : 0;

    // Chapter stats (1..10)
    const chStatsHtml = state.theory.chapters
      .filter((c) => c.chapter_id !== '0')
      .map((c) => {
        const qs = state.questions.filter((q) => q.chapter_id === c.chapter_id);
        const cSolved = qs.filter((q) => state.progress.attempts[q.id]).length;
        const cCorrect = qs.filter((q) => state.progress.attempts[q.id]?.correct).length;
        const pct = cSolved ? Math.round((cCorrect / cSolved) * 100) : 0;
        return `
          <div class="p-3 rounded-xl border border-slate-200 bg-white flex flex-col gap-2">
            <div class="flex items-center justify-between gap-2">
              <span class="text-xs font-bold text-slate-800 truncate">${esc(c.chapter_id)}장 ${esc(c.title)}</span>
              <span class="text-xs font-semibold text-slate-500 shrink-0">${cSolved}/${qs.length}</span>
            </div>
            <div class="w-full h-2 rounded-full bg-slate-100 overflow-hidden">
              <div class="h-full bg-blue-600 rounded-full" style="width:${qs.length ? Math.round((cSolved / qs.length) * 100) : 0}%"></div>
            </div>
            <div class="flex items-center justify-between text-[11px] text-slate-500">
              <span>정답률 ${pct}%</span>
              <button data-practice-ch="${esc(c.chapter_id)}" class="text-blue-600 font-semibold hover:underline">단원 풀기 →</button>
            </div>
          </div>
        `;
      })
      .join('');

    // Exam cards 1..5
    const examCardsHtml = [1, 2, 3, 4, 5]
      .map((no) => {
        const hist = state.progress.examHistory[no];
        return `
          <div class="p-4 rounded-xl border border-slate-200 bg-white flex flex-col justify-between gap-3">
            <div>
              <div class="flex items-center justify-between">
                <span class="text-sm font-bold text-slate-900">모의고사 제${no}회</span>
                ${
                  hist
                    ? `<span class="px-2 py-0.5 rounded-full text-xs font-bold ${hist.score >= 60 ? 'bg-emerald-100 text-emerald-700' : 'bg-rose-100 text-rose-700'}">${hist.score}점</span>`
                    : `<span class="px-2 py-0.5 rounded-full text-xs font-medium bg-slate-100 text-slate-500">미응시</span>`
                }
              </div>
              <p class="text-xs text-slate-500 mt-1">60문항 · 60분 · 60점 이상 합격</p>
            </div>
            <button data-start-exam="${no}" class="w-full py-2 rounded-lg bg-slate-900 text-white text-xs font-semibold hover:bg-blue-600 transition">
              ${hist ? '다시 응시하기' : '응시 시작'}
            </button>
          </div>
        `;
      })
      .join('');

    return `
      <div class="space-y-6">
        <!-- Hero Banner -->
        <section class="rounded-2xl bg-gradient-to-br from-slate-900 via-slate-800 to-blue-900 text-white p-6 sm:p-8 shadow-sm">
          <div class="flex flex-col md:flex-row md:items-center justify-between gap-6">
            <div>
              <span class="inline-block px-2.5 py-0.5 rounded-full bg-blue-500/20 border border-blue-400/30 text-blue-200 text-xs font-semibold mb-3">
                NCS 학습모듈 기반 · 이론 §꼬리표 ↔ 300제 ↔ 직전요약
              </span>
              <h1 class="text-xl sm:text-2xl font-extrabold tracking-tight">자동차정비산업기사 통합 학습 CBT</h1>
              <p class="text-sm text-slate-300 mt-1.5">문제를 풀고 해설의 <strong class="text-white">§원리 바로보기</strong>를 누르면 해당 이론과 도해가 즉시 열립니다.</p>
            </div>
            <div class="flex flex-wrap gap-2 shrink-0">
              <button data-goto="exam" class="px-4 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-sm font-bold shadow transition">실전 모의고사 풀기</button>
              <button data-goto="summary" class="px-4 py-2.5 rounded-xl bg-white/10 hover:bg-white/20 text-sm font-semibold transition">핵심 수치 빈칸 퀴즈</button>
            </div>
          </div>

          <div class="grid grid-cols-2 sm:grid-cols-4 gap-3 mt-6">
            <div class="rounded-xl bg-white/10 p-3.5">
              <div class="text-xs text-slate-300">누적 풀이</div>
              <div class="text-xl font-extrabold mt-0.5">${solved} <span class="text-xs font-normal text-slate-300">/ ${total}</span></div>
            </div>
            <div class="rounded-xl bg-white/10 p-3.5">
              <div class="text-xs text-slate-300">평균 정답률</div>
              <div class="text-xl font-extrabold mt-0.5">${accuracy}%</div>
            </div>
            <div class="rounded-xl bg-white/10 p-3.5 cursor-pointer hover:bg-white/15" data-practice-mode="wrong">
              <div class="text-xs text-slate-300">오답노트</div>
              <div class="text-xl font-extrabold text-rose-300 mt-0.5">${wrongCount}문제 →</div>
            </div>
            <div class="rounded-xl bg-white/10 p-3.5 cursor-pointer hover:bg-white/15" data-practice-mode="bookmark">
              <div class="text-xs text-slate-300">북마크</div>
              <div class="text-xl font-extrabold text-amber-300 mt-0.5">${bookmarkCount}문제 →</div>
            </div>
          </div>
        </section>

        <!-- Mock Exams -->
        <section>
          <h2 class="text-base font-bold text-slate-900 mb-3">실전 모의고사 5회 (300제)</h2>
          <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
            ${examCardsHtml}
          </div>
        </section>

        <!-- Chapter Progress -->
        <section>
          <h2 class="text-base font-bold text-slate-900 mb-3">단원별 학습 현황</h2>
          <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
            ${chStatsHtml}
          </div>
        </section>

        <!-- Backup / Restore -->
        <section class="rounded-2xl border border-slate-200 bg-white p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h3 class="text-sm font-bold text-slate-900">학습 기록 로컬 저장 & 백업</h3>
            <p class="text-xs text-slate-500 mt-0.5">모든 풀이 이력과 오답노트는 브라우저(localStorage)에 자동 저장됩니다. 기기 이동 시 JSON 파일로 백업·복원하세요.</p>
          </div>
          <div class="flex flex-wrap gap-2 shrink-0">
            <button id="btn-export-backup" class="px-3.5 py-2 rounded-lg border border-slate-300 text-xs font-semibold text-slate-700 hover:bg-slate-50">백업 다운로드 (.json)</button>
            <button id="btn-import-backup" class="px-3.5 py-2 rounded-lg border border-slate-300 text-xs font-semibold text-slate-700 hover:bg-slate-50">백업 불러오기</button>
            <button id="btn-reset-progress" class="px-3.5 py-2 rounded-lg border border-rose-200 text-xs font-semibold text-rose-600 hover:bg-rose-50">기록 초기화</button>
          </div>
        </section>
      </div>
    `;
  }

  // ---------- Render: CBT Exam Mode ----------
  function startExam(examNo) {
    stopExamTimer();
    state.exam = {
      examNo,
      started: true,
      submitted: false,
      currentIdx: 0,
      answers: {},
      flagged: {},
      omrFilter: 'all',
      secondsLeft: 3600,
      timerId: null,
    };
    state.exam.timerId = setInterval(() => {
      if (state.exam.secondsLeft > 0 && !state.exam.submitted) {
        state.exam.secondsLeft -= 1;
        const timerEl = document.getElementById('cbt-timer');
        if (timerEl) timerEl.textContent = formatTime(state.exam.secondsLeft);
        if (state.exam.secondsLeft === 0) {
          submitExam();
        }
      }
    }, 1000);
    setTab('exam');
  }

  function stopExamTimer() {
    if (state.exam.timerId) {
      clearInterval(state.exam.timerId);
      state.exam.timerId = null;
    }
  }

  function submitExam() {
    stopExamTimer();
    const qs = getExamQuestions(state.exam.examNo);
    let correctCount = 0;
    qs.forEach((q) => {
      const sel = state.exam.answers[q.id];
      if (sel) {
        recordAttempt(q, sel);
        if (sel === q.answer) correctCount += 1;
      } else {
        state.progress.wrongIds[q.id] = true;
      }
    });
    const score = Math.round((correctCount / qs.length) * 100);
    state.progress.examHistory[state.exam.examNo] = {
      score,
      correctCount,
      answers: { ...state.exam.answers },
      ts: Date.now(),
    };
    saveProgress();
    state.exam.submitted = true;
    state.exam.pdfMode = 'explain';
    state.exam.pdfQ = null;
    render();
  }

  function renderQuestionCard(q, selected, showSolution, extraHeaderHtml = '') {
    const isBookmarked = !!state.progress.bookmarks[q.id];
    const secObj = state.theory.sections[q.section_id];
    const secTitle = secObj ? secObj.title : q.section_ref || '';
    const solved = !!selected;

    const choicesHtml = q.choices
      .map((choiceText, idx) => {
        const num = idx + 1;
        const isSel = selected === num;
        const isCorrectChoice = q.answer === num;

        let cls = 'border-slate-200 bg-white hover:border-blue-400 hover:bg-blue-50/40 text-slate-800';
        if (showSolution) {
          if (isCorrectChoice) {
            cls = 'border-emerald-500 bg-emerald-50 text-emerald-950 font-semibold';
          } else if (isSel && !isCorrectChoice) {
            cls = 'border-rose-400 bg-rose-50 text-rose-900';
          } else {
            cls = 'border-slate-200 bg-slate-50/60 text-slate-500';
          }
        } else if (isSel) {
          cls = 'border-blue-600 bg-blue-50 text-blue-950 font-semibold ring-1 ring-blue-600';
        }

        return `
          <button type="button" data-q-id="${esc(q.id)}" data-choice="${num}"
            class="w-full text-left px-4 py-3 rounded-xl border transition flex items-start gap-3 ${cls}">
            <span class="shrink-0 font-bold text-sm mt-0.5">${CIRCLED[idx]}</span>
            <span class="text-sm leading-relaxed">${esc(choiceText)}</span>
          </button>
        `;
      })
      .join('');

    // 채점 결과는 카드 안에 배지만 남긴다. 해설 본문은 오른쪽 패널(renderQuestionPdfPanel)로 옮겼다.
    const verdictHtml = solved
      ? ((selected === q.answer)
          ? `<div class="mt-4 flex flex-wrap items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50/60 px-4 py-2.5">
               <span class="px-2 py-0.5 rounded bg-emerald-600 text-white text-xs font-bold">✓ 정답</span>
               <span class="text-xs font-bold text-emerald-800">${CIRCLED[q.answer - 1]} 번이 정답입니다</span>
               <span class="text-xs text-emerald-700">해설은 오른쪽 →</span>
             </div>`
          : `<div class="mt-4 flex flex-wrap items-center gap-2 rounded-xl border border-rose-200 bg-rose-50/60 px-4 py-2.5">
               <span class="px-2 py-0.5 rounded bg-rose-600 text-white text-xs font-bold">✕ 오답</span>
               <span class="text-xs font-bold text-rose-800">내 답 ${CIRCLED[selected - 1]} · 정답 ${CIRCLED[q.answer - 1]}</span>
               <span class="text-xs text-rose-700">해설은 오른쪽 →</span>
             </div>`)
      : '';

    const pdfPage = q.ref_page || (secObj ? secObj.start_page : 1);
    const rangeLabel = secObj && secObj.end_page > secObj.start_page ? ` (${secObj.start_page}~${secObj.end_page}쪽)` : '';

    const refHtml = solved
      ? `<div class="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2">
           <span class="text-xs font-bold text-slate-600">📖 §${esc(q.section_id)} ${esc(secTitle)} · PDF ${esc(pdfPage)}쪽${esc(rangeLabel)}</span>
           <div class="flex items-center gap-2">
             <button type="button" data-open-theory="${esc(q.section_id)}" data-open-theory-page="${esc(pdfPage)}"
               class="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold transition">
               이론에서 크게 보기
             </button>
             <a href="book.pdf#page=${esc(pdfPage)}" target="_blank" rel="noopener"
               class="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold transition">
               새 탭 ↗
             </a>
           </div>
         </div>`
      : '';

    return `
      <div class="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <div class="flex items-center justify-between gap-2 mb-4">
          <div class="flex items-center gap-2">
            <span class="px-2.5 py-1 rounded-lg bg-slate-900 text-white text-xs font-bold">
              ${q.exam_no}회 · ${q.q_no}번
            </span>
            ${extraHeaderHtml}
          </div>
          <button type="button" data-toggle-bookmark="${esc(q.id)}"
            class="px-2.5 py-1 rounded-lg border text-xs font-semibold transition ${
              isBookmarked ? 'border-amber-300 bg-amber-50 text-amber-700' : 'border-slate-200 text-slate-500 hover:bg-slate-50'
            }">
            ${isBookmarked ? '★ 북마크됨' : '☆ 북마크'}
          </button>
        </div>

        <h3 class="text-base sm:text-lg font-bold text-slate-900 leading-snug mb-5">
          ${esc(q.q_no)}. ${esc(q.question)}
        </h3>

        <div class="space-y-2.5">${choicesHtml}</div>
        ${verdictHtml}
        ${refHtml}
      </div>
    `;
  }

  // ---------- 우측 패널: 평소엔 원본 PDF, 클릭·채점 후엔 해설(정답·해설 페이지) ----------
  function isSolvedInCurrentView(q) {
    if (!q) return false;
    if (state.activeTab === 'practice') return !!state.practice.sessionAnswers[q.id];
    if (state.activeTab === 'exam') return !!state.exam.submitted;
    return false;
  }

  function pdfPagesOf(q) {
    const secObj = q ? state.theory.sections[q.section_id] : null;
    const theory = (q && q.ref_page) || (secObj ? secObj.start_page : 1);
    return {
      theory,
      question: (q && q.pdf_qpage) || theory,
      explanation: (q && q.pdf_epage) || theory,
    };
  }

  function panelPageFor(q, mode, pageOverride) {
    const pages = pdfPagesOf(q);
    const want = mode === 'explain' ? pages.explanation : pages.question;
    // 기억한 페이지는 같은 문항·같은 모드일 때만 쓴다
    const remembered =
      state.exam.pdfQ === (q && q.id) && state.exam.pdfMode === mode ? Number(state.exam.pdfPage) : 0;
    return Math.max(1, Math.min(528, Number(pageOverride) || remembered || want));
  }

  // 오른쪽 패널에서 보여줄 모드('pdf' | 'explain')와 페이지를 정한다.
  // 문항이 바뀌면 그 문항이 선택된 상태면 해설, 아니면 문제 페이지부터 보여준다.
  function preparePanel(q) {
    if (!q) return;
    const solved = isSolvedInCurrentView(q);
    const sameQ = state.exam.pdfQ === q.id;
    const keepMode = sameQ && (state.exam.pdfMode === 'pdf' || state.exam.pdfMode === 'explain');
    state.exam.pdfQ = q.id;
    if (!keepMode) {
      state.exam.pdfMode = solved ? 'explain' : 'pdf';
      state.exam.pdfPage = 0; // 새 문항·새 모드는 그 모드의 기본 페이지부터
    }
  }

  // PDF 패널의 페이지를 다시 그리지 않고 iframe만 갱신한다(깜빡임 방지).
  function setExamPdfPage(q, page) {
    if (!q) return;
    const pages = pdfPagesOf(q);
    const p = Math.max(1, Math.min(528, Number(page) || pages.theory));
    state.exam.pdfQ = q.id;
    state.exam.pdfPage = p;
    const iframe = document.getElementById('exam-pdf-iframe');
    if (iframe) iframe.src = `book.pdf#page=${p}&zoom=page-fit`;
    const badge = document.getElementById('exam-pdf-badge');
    if (badge) badge.textContent = `PDF ${p}쪽`;
    const input = document.getElementById('exam-pdf-input');
    if (input) input.value = String(p);
    const modeBtns = document.querySelectorAll('[data-pdf-mode]');
    modeBtns.forEach((btn) => {
      const on = btn.dataset.pdfMode === state.exam.pdfMode;
      btn.className = on
        ? 'px-2.5 py-1 rounded-lg text-xs font-bold transition bg-slate-900 text-white'
        : 'px-2.5 py-1 rounded-lg text-xs font-bold transition bg-slate-100 text-slate-600 hover:bg-slate-200';
    });
    const secBadge = document.getElementById('exam-pdf-section');
    if (secBadge) {
      const hit = secsOfChapter(q.section_id).find((x) => p >= x.start_page && p < x.end_page);
      if (hit) secBadge.textContent = `§${hit.section_id} ${hit.title}`;
    }
  }

  function secsOfChapter(sectionId) {
    const ch = state.theory.chapters.find((c) => (c.sections || []).some((x) => x.section_id === sectionId))
      || state.theory.chapters.find((c) => c.section_ids && c.section_ids.includes(sectionId));
    return (ch && ch.sections) || [];
  }

  // 이론 탭 PDF 패널의 페이지 이동 (iframe src만 교체)
  function setTheoryPdfPage(page) {
    const p = Math.max(1, Math.min(528, Number(page) || 1));
    const iframe = document.getElementById('theory-pdf-iframe');
    if (iframe) iframe.src = `book.pdf#page=${p}&zoom=page-fit`;
    const sel = document.getElementById('theory-pdf-jump');
    if (sel && Number(sel.value) !== p && ![...sel.options].some((o) => o.value === String(p))) {
      // 현재 단원이 아닌 페이지(장 처음 등)로 이동한 경우: select 는 그대로 둔다
    }
  }

  // 오른쪽 패널: [문제 PDF] [해설 PDF] 전환 + 페이지 이동.
  // 문항을 풀면(정답·오답 모두) 자동으로 '해설 PDF'로 넘어가고, 그 자리에서 채점 결과와
  // 원본 해설 페이지를 동시에 볼 수 있다.
  function renderQuestionPdfPanel(q) {
    if (!q) return '';
    const secObj = state.theory.sections[q.section_id];
    const pages = pdfPagesOf(q);
    const solved = isSolvedInCurrentView(q);
    const mode = state.exam.pdfMode === 'explain' ? 'explain' : 'pdf';
    const p = panelPageFor(q, solved ? mode : 'pdf');
    const badgeText = mode === 'explain' ? '해설' : '문제';
    const explainLocked = !solved; // 모의고사 제출 전에는 해설 잠금
    const modeBtn = (m, label, hint) => {
      const on = mode === m;
      const locked = m === 'explain' && explainLocked;
      return `<button type="button" data-pdf-mode="${m}" title="${esc(locked ? '답을 고르거나 채점하면 해설이 열립니다' : hint)}"
        class="px-2.5 py-1 rounded-lg text-xs font-bold transition ${
          locked
            ? 'bg-slate-50 text-slate-400 cursor-not-allowed'
            : on ? 'bg-slate-900 text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
        }">${label}${locked ? ' 🔒' : ''}</button>`;
    };

    const verdict = solved
      ? (q.answer === (state.activeTab === 'practice' ? state.practice.sessionAnswers[q.id] : state.exam.answers[q.id]) ?
          `<span class="px-2 py-0.5 rounded bg-emerald-600 text-white text-xs font-bold">✓ 정답</span>`
          : `<span class="px-2 py-0.5 rounded bg-rose-600 text-white text-xs font-bold">✕ 오답</span>`)
      : '';

    const explanationHtml = solved
      ? `<div class="rounded-xl border border-emerald-200 bg-emerald-50/40 p-3 space-y-1.5">
           <div class="flex flex-wrap items-center gap-2">
             ${verdict}
             <span class="text-xs font-bold text-slate-800">정답 ${CIRCLED[q.answer - 1]}</span>
             <span class="text-[11px] font-semibold text-slate-500">PDF ${pages.explanation}쪽 해설</span>
           </div>
           <p class="text-sm text-slate-800 leading-relaxed">${esc(q.explanation)}</p>
         </div>`
      : `<p class="text-xs text-slate-500 leading-relaxed px-1">
           문제를 읽고 왼쪽에서 답을 고르면, 이 자리에 해설과 정답이 바로 표시됩니다.
         </p>`;

    return `
      <div class="rounded-2xl border border-slate-200 bg-white p-3 space-y-2">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="flex flex-wrap items-center gap-1.5">
            <span id="exam-pdf-badge" class="px-2 py-0.5 rounded bg-blue-100 text-blue-800 text-xs font-bold">${badgeText} ${p}쪽</span>
            ${modeBtn('pdf', `문제 PDF ${pages.question}p`, '교재의 모의고사 문제 페이지')}
            ${modeBtn('explain', `해설 PDF ${pages.explanation}p`, '교재의 정답·해설 페이지')}
            <button type="button" data-pdf-mode="${mode === 'explain' ? 'pdf' : 'explain'}"
              class="px-2.5 py-1 rounded-lg border border-slate-300 bg-white text-xs font-bold text-slate-700 hover:bg-slate-50">
              ${mode === 'explain' ? '문제로' : '해설로'} →</button>
          </div>
          <div class="flex items-center gap-1.5">
            <button type="button" data-exam-pdf-page="${Math.max(1, p - 1)}"
              class="px-2.5 py-1 rounded-lg border border-slate-300 bg-white text-xs font-bold text-slate-700 hover:bg-slate-50">←</button>
            <input id="exam-pdf-input" type="number" min="1" max="528" value="${p}"
              class="w-16 px-1.5 py-1 rounded-lg border border-slate-300 text-xs font-bold text-center" />
            <button type="button" data-exam-pdf-page="${Math.min(528, p + 1)}"
              class="px-2.5 py-1 rounded-lg border border-slate-300 bg-white text-xs font-bold text-slate-700 hover:bg-slate-50">→</button>
            <button type="button" id="btn-exam-pdf-go"
              class="px-2.5 py-1 rounded-lg bg-slate-900 text-white text-xs font-bold hover:bg-blue-600">이동</button>
          </div>
        </div>
        <div class="flex flex-wrap items-center gap-2">
          <span id="exam-pdf-section" class="px-2 py-0.5 rounded bg-slate-100 text-slate-700 text-xs font-semibold">§${esc(q.section_id)} ${esc(secObj ? secObj.title : '')}</span>
          <button type="button" data-sec-nav="-1"
            class="px-2 py-0.5 rounded border border-slate-300 bg-white text-[11px] font-bold text-slate-700 hover:bg-slate-50">◀ 단원</button>
          <button type="button" data-sec-nav="1"
            class="px-2 py-0.5 rounded border border-slate-300 bg-white text-[11px] font-bold text-slate-700 hover:bg-slate-50">단원 ▶</button>
          <button type="button" data-exam-pdf-page="${pages.theory}"
            class="px-2 py-0.5 rounded border border-slate-300 bg-white text-[11px] font-bold text-slate-700 hover:bg-slate-50">이론 ${pages.theory}p</button>
        </div>
        ${explanationHtml}
        <iframe id="exam-pdf-iframe" src="book.pdf#page=${p}&zoom=page-fit" class="w-full h-[76vh] min-h-[500px] rounded-xl border border-slate-200 bg-white" title="원본 PDF ${p}쪽"></iframe>
      </div>
    `;
  }

  function renderExam() {
    if (!state.exam.started) {
      return `
        <div class="max-w-3xl mx-auto space-y-4">
          <h1 class="text-xl font-extrabold text-slate-900">실전 CBT 모의고사 선택</h1>
          <p class="text-sm text-slate-600">실제 시험과 동일하게 60문항 / 60분 타이머로 진행됩니다. 제출 후 모든 문항의 해설과 이론 원리 점프를 이용할 수 있습니다.</p>
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2">
            ${[1, 2, 3, 4, 5]
              .map((no) => {
                const hist = state.progress.examHistory[no];
                return `
                  <div class="p-5 rounded-2xl border border-slate-200 bg-white flex items-center justify-between gap-4">
                    <div>
                      <div class="text-base font-bold text-slate-900">모의고사 제${no}회</div>
                      <div class="text-xs text-slate-500 mt-1">${hist ? `최근 점수: ${hist.score}점 (${hist.correctCount}/60)` : '60문항 · 60분'}</div>
                    </div>
                    <button data-start-exam="${no}" class="px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold transition">시작하기</button>
                  </div>
                `;
              })
              .join('')}
          </div>
        </div>
      `;
    }

    const qs = getExamQuestions(state.exam.examNo);
    const curQ = qs[state.exam.currentIdx] || qs[0];
    preparePanel(curQ);
    const answeredCount = Object.keys(state.exam.answers).length;
    const isFlagged = !!state.exam.flagged[curQ.id];

    const flagBtnHtml = `
      <button type="button" data-toggle-flag="${esc(curQ.id)}"
        class="px-2.5 py-1 rounded-lg border text-xs font-semibold ${
          isFlagged ? 'border-orange-300 bg-orange-50 text-orange-700' : 'border-slate-200 text-slate-500 hover:bg-slate-50'
        }">
        ${isFlagged ? '⚑ 체크됨' : '⚐ 나중에 보기'}
      </button>
    `;

    // OMR items
    const omrHtml = qs
      .map((q, idx) => {
        const sel = state.exam.answers[q.id];
        const flg = !!state.exam.flagged[q.id];
        if (state.exam.omrFilter === 'unanswered' && sel) return '';
        if (state.exam.omrFilter === 'flagged' && !flg) return '';

        let cls = 'bg-slate-100 text-slate-600 border-slate-200';
        if (state.exam.submitted) {
          cls =
            sel === q.answer
              ? 'bg-emerald-100 text-emerald-800 border-emerald-300'
              : 'bg-rose-100 text-rose-800 border-rose-300';
        } else if (sel) {
          cls = 'bg-blue-600 text-white border-blue-600';
        }
        if (idx === state.exam.currentIdx) {
          cls += ' ring-2 ring-slate-900 ring-offset-1';
        }
        return `
          <button type="button" data-omr-idx="${idx}"
            class="relative h-9 rounded-lg border text-xs font-bold transition ${cls}">
            ${q.q_no}
            ${flg ? '<span class="absolute -top-1 -right-1 w-2.5 h-2.5 rounded-full bg-orange-500"></span>' : ''}
          </button>
        `;
      })
      .join('');

    let resultBanner = '';
    if (state.exam.submitted) {
      const hist = state.progress.examHistory[state.exam.examNo];
      const pass = hist.score >= 60;
      resultBanner = `
        <div class="mb-4 rounded-2xl border p-4 flex flex-wrap items-center justify-between gap-3 ${
          pass ? 'border-emerald-300 bg-emerald-50 text-emerald-950' : 'border-rose-300 bg-rose-50 text-rose-950'
        }">
          <div>
            <div class="text-sm font-extrabold">모의고사 제${state.exam.examNo}회 채점 결과: ${hist.score}점 (${hist.correctCount}/60 정답) · ${pass ? '합격권!' : '불합격 (60점 미만)'}</div>
            <div class="text-xs opacity-80 mt-0.5">아래에서 문항별 해설과 [📖 원리 바로보기]로 바로 복습하세요.</div>
          </div>
          <button data-start-exam="${state.exam.examNo}" class="px-3.5 py-2 rounded-lg bg-slate-900 text-white text-xs font-bold">다시 풀기</button>
        </div>
      `;
    }

    return `
      <div>
        <!-- Top Exam Status Bar -->
        <div class="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white px-4 py-3">
          <div class="flex items-center gap-3">
            <span class="font-bold text-sm text-slate-900">제${state.exam.examNo}회 모의고사</span>
            <span class="text-xs text-slate-500">응답 ${answeredCount} / ${qs.length}</span>
            <span class="hidden sm:inline text-[11px] text-slate-400">단축키 1~4 답 · ←/→ 문항</span>
          </div>
          <div class="flex items-center gap-3">
            <div class="flex items-center gap-1.5 px-3 py-1 rounded-lg bg-slate-100 text-slate-800 text-xs font-bold">
              <span>⏱</span>
              <span id="cbt-timer">${formatTime(state.exam.secondsLeft)}</span>
            </div>
            ${
              !state.exam.submitted
                ? `<button id="btn-submit-exam" class="px-4 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold transition">답안 제출 · 채점</button>`
                : `<button id="btn-exit-exam" class="px-3 py-1.5 rounded-lg border border-slate-300 text-xs font-semibold text-slate-700">회차 목록</button>`
            }
          </div>
        </div>

        ${resultBanner}

        <!-- OMR strip (전체 폭, 접힘 없이 컴팩트하게) -->
        <div class="mb-4 rounded-2xl border border-slate-200 bg-white px-4 py-3">
          <div class="flex items-center justify-between mb-2">
            <h3 class="text-xs font-bold text-slate-900">OMR 답안지</h3>
            <div class="flex gap-1 text-[11px]">
              <button data-omr-filter="all" class="px-2 py-0.5 rounded ${state.exam.omrFilter === 'all' ? 'bg-slate-900 text-white font-bold' : 'bg-slate-100 text-slate-600'}">전체</button>
              <button data-omr-filter="unanswered" class="px-2 py-0.5 rounded ${state.exam.omrFilter === 'unanswered' ? 'bg-slate-900 text-white font-bold' : 'bg-slate-100 text-slate-600'}">미풀이</button>
              <button data-omr-filter="flagged" class="px-2 py-0.5 rounded ${state.exam.omrFilter === 'flagged' ? 'bg-slate-900 text-white font-bold' : 'bg-slate-100 text-slate-600'}">체크</button>
            </div>
          </div>
          <div class="grid grid-cols-10 sm:grid-cols-15 lg:grid-cols-20 gap-1 max-h-[132px] overflow-y-auto p-0.5">
            ${omrHtml || '<p class="col-span-10 text-xs text-slate-400 py-4 text-center">해당하는 문항이 없습니다.</p>'}
          </div>
        </div>

        <div class="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
          <!-- Left: Question -->
          <div class="lg:col-span-7 space-y-4">
            ${renderQuestionCard(curQ, state.exam.answers[curQ.id], state.exam.submitted, flagBtnHtml)}

            <div class="flex items-center justify-between">
              <button id="btn-exam-prev" ${state.exam.currentIdx === 0 ? 'disabled' : ''}
                class="px-4 py-2 rounded-xl border border-slate-300 bg-white text-sm font-semibold text-slate-700 disabled:opacity-40 hover:bg-slate-50">
                ← 이전 문항
              </button>
              <span class="text-xs font-semibold text-slate-500">${state.exam.currentIdx + 1} / ${qs.length}</span>
              <button id="btn-exam-next" ${state.exam.currentIdx >= qs.length - 1 ? 'disabled' : ''}
                class="px-4 py-2 rounded-xl bg-slate-900 text-white text-sm font-semibold disabled:opacity-40 hover:bg-slate-800">
                다음 문항 →
              </button>
            </div>
          </div>

          <!-- Right: 원본 PDF (문항이 바뀌면 해당 페이지로 자동 이동) -->
          <aside class="lg:col-span-5 sticky top-20">
            ${renderQuestionPdfPanel(curQ)}
          </aside>
        </div>
      </div>
    `;
  }

  // ---------- 정답 선택 (클릭·숫자키 공용) ----------
  function currentQuestion() {
    if (state.activeTab === 'practice') return state.practice.list[state.practice.currentIdx] || null;
    if (state.activeTab === 'exam' && state.exam.started) {
      return getExamQuestions(state.exam.examNo)[state.exam.currentIdx] || null;
    }
    return null;
  }

  function answerChoice(qId, choice) {
    if (!(choice >= 1 && choice <= 4)) return false;
    const q = state.questions.find((x) => x.id === qId);
    if (!q) return false;
    if (state.activeTab === 'exam') {
      if (!state.exam.started || state.exam.submitted) return false;
      state.exam.answers[qId] = choice;
      // 모의고사는 제출 전에 정답을 알려 주지 않는다 → 패널은 문제 PDF 그대로
      render();
      return true;
    }
    if (state.activeTab === 'practice') {
      if (state.practice.sessionAnswers[qId]) return false; // 이미 푼 문항은 다시 채점하지 않는다
      state.practice.sessionAnswers[qId] = choice;
      recordAttempt(q, choice);
      state.exam.pdfMode = 'explain';
      state.exam.pdfQ = qId;
      render();
      return true;
    }
    return false;
  }

  function goAdjacentQuestion(delta) {
    if (state.activeTab === 'practice') {
      const next = state.practice.currentIdx + delta;
      if (next < 0 || next >= state.practice.list.length) return false;
      state.practice.currentIdx = next;
      render();
      return true;
    }
    if (state.activeTab === 'exam' && state.exam.started) {
      const qs = getExamQuestions(state.exam.examNo);
      const next = state.exam.currentIdx + delta;
      if (next < 0 || next >= qs.length) return false;
      state.exam.currentIdx = next;
      render();
      return true;
    }
    return false;
  }

  // 키보드: 1~4 답 고르기, ←/→ 문항 이동. 입력창에 포커스가 있으면 건드리지 않는다.
  function handleShortcutKey(e) {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const el = document.activeElement;
    if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable)) return;
    if (!document.getElementById('image-modal')?.classList.contains('hidden')) return;
    if (state.drawerSectionId) return;

    if (/^[1-4]$/.test(e.key)) {
      const q = currentQuestion();
      if (q && answerChoice(q.id, Number(e.key))) e.preventDefault();
      return;
    }
    if (e.key === 'ArrowLeft' && !e.shiftKey && !e.altKey) {
      if (goAdjacentQuestion(-1)) e.preventDefault();
      return;
    }
    if (e.key === 'ArrowRight' && !e.shiftKey && !e.altKey) {
      if (goAdjacentQuestion(1)) e.preventDefault();
    }
  }

  // ---------- Render: Practice (Chapter / Wrong / Bookmark) ----------
  function rebuildPracticeList() {
    const { mode, chapterId } = state.practice;
    if (mode === 'wrong') {
      state.practice.list = state.questions.filter((q) => state.progress.wrongIds[q.id]);
    } else if (mode === 'bookmark') {
      state.practice.list = state.questions.filter((q) => state.progress.bookmarks[q.id]);
    } else {
      state.practice.list =
        chapterId === 'all'
          ? [...state.questions]
          : state.questions.filter((q) => q.chapter_id === chapterId);
    }
    state.practice.currentIdx = 0;
    state.practice.sessionAnswers = {};
  }

  function renderPractice() {
    if (!state.practice.list.length && state.practice.mode === 'chapter') {
      rebuildPracticeList();
    }

    const wrongCount = Object.keys(state.progress.wrongIds).length;
    const bmCount = Object.keys(state.progress.bookmarks).length;

    const chOptions = [
      `<option value="all" ${state.practice.chapterId === 'all' ? 'selected' : ''}>전체 장 (300문항)</option>`,
      ...state.theory.chapters
        .filter((c) => c.chapter_id !== '0')
        .map((c) => {
          const cnt = state.questions.filter((q) => q.chapter_id === c.chapter_id).length;
          return `<option value="${esc(c.chapter_id)}" ${state.practice.chapterId === c.chapter_id ? 'selected' : ''}>${esc(c.chapter_id)}장 ${esc(c.title)} (${cnt})</option>`;
        }),
    ].join('');

    const list = state.practice.list;
    const curQ = list[state.practice.currentIdx];
    preparePanel(curQ);

    return `
      <div class="max-w-7xl mx-auto space-y-5">
        <!-- Filter Bar -->
        <div class="rounded-2xl border border-slate-200 bg-white p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div class="flex flex-wrap gap-1.5">
            <button data-p-mode="chapter" class="px-3 py-1.5 rounded-lg text-xs font-bold ${state.practice.mode === 'chapter' ? 'bg-blue-600 text-white' : 'bg-slate-100 text-slate-700'}">단원별 풀이</button>
            <button data-p-mode="wrong" class="px-3 py-1.5 rounded-lg text-xs font-bold ${state.practice.mode === 'wrong' ? 'bg-rose-600 text-white' : 'bg-slate-100 text-slate-700'}">오답노트 (${wrongCount})</button>
            <button data-p-mode="bookmark" class="px-3 py-1.5 rounded-lg text-xs font-bold ${state.practice.mode === 'bookmark' ? 'bg-amber-600 text-white' : 'bg-slate-100 text-slate-700'}">북마크 (${bmCount})</button>
          </div>
          ${
            state.practice.mode === 'chapter'
              ? `<select id="practice-ch-select" class="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold bg-white">${chOptions}</select>`
              : ''
          }
        </div>

        ${
          !curQ
            ? `<div class="rounded-2xl border border-slate-200 bg-white p-12 text-center text-slate-500 text-sm">
                표시할 문제가 없습니다. ${state.practice.mode === 'wrong' ? '틀린 문제가 없거나 모두 복습했습니다!' : ''}
               </div>`
            : `
              <div class="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
                <!-- Left: 문제 -->
                <div class="lg:col-span-7 space-y-4">
                  ${renderQuestionCard(
                    curQ,
                    state.practice.sessionAnswers[curQ.id],
                    !!state.practice.sessionAnswers[curQ.id],
                    `<span class="text-xs font-semibold text-slate-500">§${esc(curQ.section_id)}</span>`
                  )}
                  <div class="flex items-center justify-between">
                    <button id="btn-prac-prev" ${state.practice.currentIdx === 0 ? 'disabled' : ''}
                      class="px-4 py-2 rounded-xl border border-slate-300 bg-white text-sm font-semibold text-slate-700 disabled:opacity-40 hover:bg-slate-50">
                      ← 이전
                    </button>
                    <span class="text-xs font-semibold text-slate-500">${state.practice.currentIdx + 1} / ${list.length}</span>
                    <button id="btn-prac-next" ${state.practice.currentIdx >= list.length - 1 ? 'disabled' : ''}
                      class="px-4 py-2 rounded-xl bg-slate-900 text-white text-sm font-semibold disabled:opacity-40 hover:bg-slate-800">
                      다음 →
                    </button>
                  </div>
                </div>
                <!-- Right: 원본 PDF (문항이 바뀌면 해당 페이지로 자동 이동) -->
                <aside class="lg:col-span-5 sticky top-20">
                  ${renderQuestionPdfPanel(curQ)}
                </aside>
              </div>
            `
        }
      </div>
    `;
  }

  // ---------- Render: Theory Browser ----------
  function renderTheory() {
    const search = state.theoryView.search.trim().toLowerCase();
    const curSec = state.theory.sections[state.theoryView.sectionId] || Object.values(state.theory.sections)[0];

    const tocHtml = state.theory.chapters
      .map((ch) => {
        const matchedSecs = ch.section_ids
          .map((id) => state.theory.sections[id])
          .filter((sec) => {
            if (!sec) return false;
            if (!search) return true;
            return (
              sec.title.toLowerCase().includes(search) ||
              sec.section_id.includes(search) ||
              (sec.blocks || []).some((b) => b.lines.join(' ').toLowerCase().includes(search))
            );
          });
        if (search && matchedSecs.length === 0) return '';
        return `
          <div class="mb-3">
            <div class="text-xs font-extrabold text-slate-500 px-2 py-1">${esc(ch.chapter_id)}장 · ${esc(ch.title)}</div>
            <div class="space-y-0.5">
              ${matchedSecs
                .map((sec) => {
                  const active = curSec && sec.section_id === curSec.section_id;
                  return `
                    <button data-select-sec="${esc(sec.section_id)}"
                      class="w-full text-left px-2.5 py-1.5 rounded-lg text-xs transition ${
                        active ? 'bg-blue-600 text-white font-bold' : 'text-slate-700 hover:bg-slate-100'
                      }">
                      <span class="opacity-75 mr-1">§${esc(sec.section_id)}</span>${esc(sec.title)}
                    </button>
                  `;
                })
                .join('')}
            </div>
          </div>
        `;
      })
      .join('');

    const relatedCount = curSec ? state.questions.filter((q) => q.section_id === curSec.section_id).length : 0;

    return `
      <div class="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        <aside class="lg:col-span-4 rounded-2xl border border-slate-200 bg-white p-4 lg:sticky lg:top-20">
          <input id="theory-search" type="search" value="${esc(state.theoryView.search)}"
            placeholder="절 제목·키워드 검색 (예: MDPS, 스톨, 유성기어)"
            class="w-full mb-3 px-3 py-2 rounded-xl border border-slate-300 text-xs focus:outline-none focus:ring-2 focus:ring-blue-500" />
          <div class="max-h-[320px] lg:max-h-[65vh] overflow-y-auto pr-1">
            ${tocHtml || '<p class="text-xs text-slate-400 text-center py-6">검색 결과가 없습니다.</p>'}
          </div>
        </aside>

        <section class="lg:col-span-8 space-y-4">
          ${
            curSec
              ? `
              <div class="rounded-2xl border border-slate-200 bg-white p-5 sm:p-6">
                <div class="flex flex-wrap items-center justify-between gap-2 mb-2">
                  <div class="flex items-center gap-2">
                    <span class="px-2.5 py-0.5 rounded bg-blue-100 text-blue-800 text-xs font-bold">§${esc(curSec.section_id)}</span>
                    <span class="text-xs text-slate-500">교재 ${curSec.start_page}~${curSec.end_page}p</span>
                    <button type="button" data-open-pdf-page="${curSec.start_page}" class="px-2 py-0.5 rounded bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-semibold">📄 원본 PDF</button>
                  </div>
                  ${
                    relatedCount > 0
                      ? `<span class="text-xs font-semibold text-emerald-700 bg-emerald-50 px-2.5 py-1 rounded-full">관련 모의고사 ${relatedCount}문항</span>`
                      : ''
                  }
                </div>
                <h1 class="text-xl font-extrabold text-slate-900">${esc(curSec.title)}</h1>
                ${curSec.textbook_ref ? `<p class="text-xs text-slate-500 mt-1">${esc(curSec.textbook_ref)}</p>` : ''}
                <div class="mt-4 pt-3 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2">
                  <div class="inline-flex rounded-lg bg-slate-100 p-1">
                    <button type="button" data-theory-mode="pdf"
                      class="px-3 py-1 rounded-md text-xs font-bold transition ${state.theoryView.mode === 'pdf' ? 'bg-white text-blue-600 shadow-sm' : 'text-slate-600 hover:text-slate-900'}">
                      📄 실제 PDF 화면 (p.${curSec.start_page})
                    </button>
                    <button type="button" data-theory-mode="text"
                      class="px-3 py-1 rounded-md text-xs font-bold transition ${state.theoryView.mode === 'text' ? 'bg-white text-blue-600 shadow-sm' : 'text-slate-600 hover:text-slate-900'}">
                      📝 요약 텍스트·도해
                    </button>
                  </div>
                  <a href="book.pdf#page=${curSec.start_page}" target="_blank" rel="noopener"
                    class="px-2.5 py-1 rounded-lg border border-slate-200 text-xs font-semibold text-slate-600 hover:bg-slate-50">
                    새 탭에서 열기 ↗
                  </a>
                </div>
              </div>
              <div class="space-y-4">
                ${
                  state.theoryView.mode === 'pdf'
                    ? (() => {
                        const chMeta = state.theory.chapters.find((c) => c.chapter_id === curSec.chapter_id);
                        const secs = (chMeta && chMeta.sections) || [];
                        const idx = secs.findIndex((x) => x.section_id === curSec.section_id);
                        // 장 전체(시작~끝)를 한 화면 범위로 잡는다 → 스크롤로 단원을 찾지 않아도 된다
                        const chStart = (chMeta && chMeta.start_page) || curSec.start_page;
                        const chEnd = secs.length ? secs[secs.length - 1].end_page : curSec.end_page;
                        return `
                         <div class="rounded-2xl border border-slate-200 bg-white p-3 space-y-2 shadow-sm">
                           <div class="flex flex-wrap items-center justify-between gap-2">
                             <div class="flex flex-wrap items-center gap-1.5">
                               <span class="px-2 py-0.5 rounded bg-slate-900 text-white text-xs font-bold">${esc(curSec.chapter_id)}장 · ${esc(chMeta ? chMeta.title : '')}</span>
                               <span class="px-2 py-0.5 rounded bg-slate-100 text-slate-700 text-xs font-bold">교재 ${chStart}~${chEnd}p</span>
                             </div>
                             <div class="flex flex-wrap items-center gap-1.5">
                               <button type="button" data-theory-pdf="${chStart}"
                                 class="px-2.5 py-1 rounded-lg bg-slate-900 text-white text-xs font-bold hover:bg-blue-600">장 처음(${chStart}p)</button>
                               <button type="button" data-theory-pdf="${curSec.start_page}"
                                 class="px-2.5 py-1 rounded-lg bg-blue-600 text-white text-xs font-bold hover:bg-blue-700">이 단원(${curSec.start_page}p)</button>
                               <select id="theory-pdf-jump" class="max-w-[240px] rounded-lg border border-slate-300 px-2 py-1 text-xs font-semibold bg-white">
                                 ${secs.map((x, i) => `<option value="${x.section_id}" ${i === idx ? 'selected' : ''}>§${esc(x.section_id)} ${esc(x.title)} (${x.start_page}p)</option>`).join('')}
                               </select>
                             </div>
                           </div>
                           <div class="flex flex-wrap gap-1">
                             ${secs.map((x) => `<button type="button" data-theory-pdf="${x.start_page}"
                               class="px-2 py-0.5 rounded text-[11px] font-semibold border ${x.section_id === curSec.section_id ? 'bg-blue-600 text-white border-blue-600' : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'}">§${esc(x.section_id)} <span class="opacity-70">${x.start_page}p</span></button>`).join('')}
                           </div>
                           <iframe id="theory-pdf-iframe" src="book.pdf#page=${curSec.start_page}&zoom=page-fit" class="w-full h-[78vh] min-h-[560px] rounded-xl border border-slate-200 bg-white" title="이론 PDF p.${curSec.start_page}"></iframe>
                         </div>`;
                      })()
                    : `<div class="space-y-3">${renderSectionContent(curSec)}</div>`
                }
              </div>
            `
              : ''
          }
        </section>
      </div>
    `;
  }

  // ---------- Render: Summary & Flashcards ----------
  function maskNumbersHtml(text, revealAll) {
    // Mask numeric expressions with units/ranges like 3~7bar, 1.2초, 12.5%, 60Ω, 1,000rpm, 200회
    const re = /(\d[\d.,~:\-\/]*(?:\s*(?:bar|kPa|MPa|psi|rpm|km\/h|m\/s|mm|cm|cc|L|℃|°C|Ω|kΩ|MΩ|V|mV|A|mA|Hz|kHz|ms|초|분|시간|회|단|링크|배|%|℃|도))?)/g;
    return esc(text).replace(re, (match) => {
      if (!/\d/.test(match)) return match;
      return `<button type="button" class="cloze-blank ${revealAll ? 'revealed' : ''}" data-cloze>${match}</button>`;
    });
  }

  function renderSummary() {
    const { subTab, category, search, revealAll } = state.summaryView;
    const subNav = `
      <div class="flex flex-wrap items-center justify-between gap-3 mb-5">
        <div class="flex gap-1.5 bg-white p-1 rounded-xl border border-slate-200">
          <button data-sum-tab="numbers" class="px-3.5 py-1.5 rounded-lg text-xs font-bold ${subTab === 'numbers' ? 'bg-blue-600 text-white' : 'text-slate-600 hover:bg-slate-100'}">핵심 수치 빈칸 퀴즈 (55)</button>
          <button data-sum-tab="chapters" class="px-3.5 py-1.5 rounded-lg text-xs font-bold ${subTab === 'chapters' ? 'bg-blue-600 text-white' : 'text-slate-600 hover:bg-slate-100'}">장별 핵심 요약</button>
          <button data-sum-tab="glossary" class="px-3.5 py-1.5 rounded-lg text-xs font-bold ${subTab === 'glossary' ? 'bg-blue-600 text-white' : 'text-slate-600 hover:bg-slate-100'}">용어 사전 (139)</button>
        </div>
      </div>
    `;

    let body = '';
    if (subTab === 'numbers') {
      const cats = ['전체', ...new Set(state.summary.key_numbers.map((k) => k.category))];
      const items = state.summary.key_numbers.filter((k) => category === '전체' || k.category === category);
      body = `
        <div class="space-y-4">
          <div class="flex flex-wrap items-center justify-between gap-3">
            <div class="flex flex-wrap gap-1.5">
              ${cats
                .map(
                  (c) => `<button data-sum-cat="${esc(c)}" class="px-2.5 py-1 rounded-lg text-xs font-semibold border ${category === c ? 'bg-slate-900 text-white border-slate-900' : 'bg-white text-slate-600 border-slate-200'}">${esc(c)}</button>`
                )
                .join('')}
            </div>
            <button id="btn-toggle-reveal" class="px-3.5 py-1.5 rounded-lg bg-blue-50 text-blue-700 border border-blue-200 text-xs font-bold">
              ${revealAll ? '모두 가리기' : '정답 모두 보기'}
            </button>
          </div>
          <p class="text-xs text-slate-500">회색 빈칸을 탭(클릭)하면 숨겨진 수치가 나타납니다.</p>
          <div class="rounded-2xl border border-slate-200 bg-white divide-y divide-slate-100 overflow-hidden">
            ${items
              .map(
                (row) => `
              <div class="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div>
                  <span class="inline-block px-2 py-0.5 rounded bg-slate-100 text-slate-600 text-[11px] font-bold mr-2">${esc(row.category)}</span>
                  <span class="text-sm font-bold text-slate-900">${esc(row.item)}</span>
                </div>
                <div class="text-sm text-slate-800 leading-relaxed">${maskNumbersHtml(row.value, revealAll)}</div>
              </div>
            `
              )
              .join('')}
          </div>
        </div>
      `;
    } else if (subTab === 'chapters') {
      body = `
        <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
          ${state.summary.chapter_summaries
            .map(
              (ch) => `
            <div class="rounded-2xl border border-slate-200 bg-white p-5">
              <h3 class="text-sm font-extrabold text-slate-900 mb-3">${esc(ch.chapter_id)}장 · ${esc(ch.title)}</h3>
              <ul class="space-y-2.5 text-xs text-slate-700 leading-relaxed">
                ${ch.items
                  .map(
                    (it) => `
                  <li class="flex items-start justify-between gap-2 pb-2 border-b border-slate-100 last:border-0 last:pb-0">
                    <span>• ${esc(it.text)}</span>
                    ${
                      it.section_id
                        ? `<button type="button" data-open-theory="${esc(it.section_id)}" class="shrink-0 px-2 py-0.5 rounded bg-blue-50 text-blue-700 font-bold hover:bg-blue-100">§${esc(it.section_id)}</button>`
                        : ''
                    }
                  </li>
                `
                  )
                  .join('')}
              </ul>
            </div>
          `
            )
            .join('')}
        </div>
      `;
    } else {
      const q = search.trim().toLowerCase();
      const terms = state.summary.glossary.filter(
        (g) => !q || g.term.toLowerCase().includes(q) || g.definition.toLowerCase().includes(q)
      );
      body = `
        <div class="space-y-4">
          <input id="glossary-search" type="search" value="${esc(search)}" placeholder="용어 또는 설명 검색 (예: 람다, 캐스터, CAN)"
            class="w-full max-w-md px-3.5 py-2 rounded-xl border border-slate-300 bg-white text-sm focus:outline-none focus:ring-2 focus:ring-blue-500" />
          <div class="grid grid-cols-1 md:grid-cols-2 gap-3">
            ${terms
              .map(
                (g) => `
              <div class="rounded-xl border border-slate-200 bg-white p-4 flex flex-col justify-between gap-2">
                <div>
                  <div class="text-sm font-bold text-slate-900">${esc(g.term)}</div>
                  <p class="text-xs text-slate-600 mt-1 leading-relaxed">${esc(g.definition)}</p>
                </div>
                <div class="flex flex-wrap gap-1.5">
                  ${(g.section_ids || [])
                    .map(
                      (sid) =>
                        `<button type="button" data-open-theory="${esc(sid)}" class="px-2 py-0.5 rounded bg-blue-50 text-blue-700 text-[11px] font-bold hover:bg-blue-100">📖 §${esc(sid)}</button>`
                    )
                    .join('')}
                </div>
              </div>
            `
              )
              .join('')}
          </div>
        </div>
      `;
    }

    return `<div class="max-w-6xl mx-auto">${subNav}${body}</div>`;
  }

  // ---------- Render: Full PDF Viewer ----------
  function renderPdf() {
    const p = Math.max(1, Math.min(528, Number(state.pdfPage) || 1));
    const quickJumps = [
      ['표지', 1],
      ['목차', 4],
      ['0장 큰그림', 9],
      ['1장 자동변속기', 22],
      ['2장 현가', 53],
      ['3장 조향', 85],
      ['4장 제동', 118],
      ['5장 디젤', 153],
      ['6장 가솔린', 195],
      ['7장 배출가스', 253],
      ['8장 냉난방', 295],
      ['9장 편의', 353],
      ['10장 네트워크', 400],
      ['모의1회', 451],
      ['모의2회', 463],
      ['모의3회', 475],
      ['모의4회', 487],
      ['모의5회', 498],
      ['요약본', 511],
      ['핵심수치', 516],
      ['용어사전', 524],
    ];

    return `
      <div class="space-y-3">
        <div class="rounded-2xl border border-slate-200 bg-white p-4 space-y-3">
          <div class="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h1 class="text-base font-extrabold text-slate-900">원본 PDF 전체 보기 (총 528페이지)</h1>
              <p class="text-xs text-slate-500">로컬 서버 환경에서 원본 도해·표·전체 본문을 그대로 열람할 수 있습니다.</p>
            </div>
            <div class="flex flex-wrap items-center gap-2">
              ${
                state.pdfReturnTab && state.pdfReturnTab !== 'pdf'
                  ? `<button id="btn-pdf-return" class="px-3 py-1.5 rounded-lg bg-blue-600 text-white text-xs font-bold hover:bg-blue-700">← 풀던 화면으로 돌아가기</button>`
                  : ''
              }
              <input id="pdf-page-input" type="number" min="1" max="528" value="${p}"
                class="w-20 px-2.5 py-1.5 rounded-lg border border-slate-300 text-xs font-bold text-center" />
              <button id="btn-pdf-jump" class="px-3 py-1.5 rounded-lg bg-slate-900 text-white text-xs font-bold hover:bg-blue-600">페이지 이동</button>
              <a href="book.pdf#page=${p}" target="_blank" rel="noopener"
                class="px-3 py-1.5 rounded-lg border border-slate-300 text-xs font-semibold text-slate-700 hover:bg-slate-50">
                새 탭에서 열기 ↗
              </a>
            </div>
          </div>
          <div class="flex flex-wrap gap-1.5">
            ${quickJumps
              .map(
                ([label, pg]) => `
              <button type="button" data-open-pdf-page="${pg}"
                class="px-2.5 py-1 rounded-lg text-[11px] font-semibold border transition ${
                  p === pg ? 'bg-blue-600 text-white border-blue-600' : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                }">
                ${label} <span class="opacity-70">p.${pg}</span>
              </button>
            `
              )
              .join('')}
          </div>
        </div>

        <div class="rounded-2xl border border-slate-200 bg-white overflow-hidden shadow-sm">
          <iframe id="pdf-iframe" src="book.pdf#page=${p}" class="w-full h-[75vh] min-h-[540px]" title="원본 PDF 뷰어"></iframe>
        </div>
      </div>
    `;
  }

  // ---------- Main Render ----------
  function render() {
    const main = document.getElementById('app-main');
    if (!main) return;
    // 이론 탭: 현재 장이 아직 안 받아졌으면 로딩 표시 + 백그라운드 로드
    if (state.activeTab === 'theory') {
      const kw = state.theoryView.search.trim();
      if (kw && state.theory._index) {
        const missing = state.theory.chapters
          .map((c) => String(c.chapter_id))
          .filter((id) => !state.theory._loaded.has(id));
        if (missing.length) {
          main.innerHTML = `
            <div class="flex flex-col items-center justify-center py-24 text-slate-500">
              <div class="w-8 h-8 border-4 border-blue-600 border-t-transparent rounded-full animate-spin mb-3"></div>
              <p class="text-sm font-medium">전체 이론을 검색하는 중… (${missing.length}장)</p>
            </div>`;
          Promise.all(missing.map((id) => loadChapter(id)))
            .then(() => render())
            .catch(showDataError);
          return;
        }
      }
      const cur = state.theory.sections[state.theoryView.sectionId];
      if (cur && cur._stub) {
        main.innerHTML = `
          <div class="flex flex-col items-center justify-center py-24 text-slate-500">
            <div class="w-8 h-8 border-4 border-blue-600 border-t-transparent rounded-full animate-spin mb-3"></div>
            <p class="text-sm font-medium">${esc(state.theoryView.sectionId.split('-')[0])}장 이론을 불러오는 중…</p>
          </div>`;
        ensureSection(state.theoryView.sectionId)
          .then(() => render())
          .catch(showDataError);
        return;
      }
    }
    if (state.activeTab === 'home') main.innerHTML = renderHome();
    else if (state.activeTab === 'exam') main.innerHTML = renderExam();
    else if (state.activeTab === 'practice') main.innerHTML = renderPractice();
    else if (state.activeTab === 'theory') main.innerHTML = renderTheory();
    else if (state.activeTab === 'summary') main.innerHTML = renderSummary();
    else if (state.activeTab === 'pdf') main.innerHTML = renderPdf();
  }

  // ---------- Global Event Delegation ----------
  function bindEvents() {
    document.getElementById('brand-btn').addEventListener('click', () => setTab('home'));
    document.querySelectorAll('.nav-btn').forEach((btn) => {
      btn.addEventListener('click', () => setTab(btn.dataset.tab));
    });

    // Drawer & Modal
    document.getElementById('drawer-backdrop').addEventListener('click', closeTheoryDrawer);
    document.getElementById('drawer-close').addEventListener('click', closeTheoryDrawer);
    document.getElementById('drawer-close-bottom').addEventListener('click', closeTheoryDrawer);
    document.getElementById('drawer-open-pdf').addEventListener('click', () => {
      state.pdfReturnTab = state.activeTab;
      state.pdfPage = state.drawerStartPage || 1;
      closeTheoryDrawer();
      setTab('pdf');
    });
    document.getElementById('image-modal-close').addEventListener('click', closeImageModal);
    document.getElementById('image-modal').addEventListener('click', (e) => {
      if (e.target.id === 'image-modal') closeImageModal();
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        closeTheoryDrawer();
        closeImageModal();
        return;
      }
      handleShortcutKey(e);
    });

    // Backup file input
    document.getElementById('backup-file-input').addEventListener('change', (e) => {
      const file = e.target.files[0];
      if (file) importBackup(file);
      e.target.value = '';
    });

    // Main delegated clicks
    document.getElementById('app-main').addEventListener('click', (e) => {
      const target = e.target.closest('button, [data-practice-mode]');
      if (!target) return;

      if (target.dataset.goto) {
        setTab(target.dataset.goto);
        return;
      }
      if (target.dataset.startExam) {
        startExam(Number(target.dataset.startExam));
        return;
      }
      if (target.dataset.practiceCh) {
        state.practice.mode = 'chapter';
        state.practice.chapterId = target.dataset.practiceCh;
        rebuildPracticeList();
        setTab('practice');
        return;
      }
      if (target.dataset.practiceMode) {
        state.practice.mode = target.dataset.practiceMode;
        rebuildPracticeList();
        setTab('practice');
        return;
      }
      if (target.dataset.openTheory) {
        openTheoryDrawer(target.dataset.openTheory, target.dataset.openTheoryPage);
        return;
      }
      if (target.dataset.theoryMode) {
        state.theoryView.mode = target.dataset.theoryMode;
        render();
        return;
      }
      if (target.dataset.theoryPdf) {
        // 이론 화면: 단원 버튼을 누르면 그 단원을 선택하고 해당 페이지를 바로 띄운다
        const pg = Number(target.dataset.theoryPdf) || 1;
        const secList = secsOfChapter(state.theoryView.sectionId);
        const hit = secList.find((x) => Number(x.start_page) === pg);
        if (hit && hit.section_id !== state.theoryView.sectionId) {
          state.theoryView.sectionId = hit.section_id;
          state.theoryView.mode = 'pdf';
          render();
          return;
        }
        setTheoryPdfPage(pg);
        return;
      }
      if (target.dataset.openPdfPage) {
        if (state.activeTab !== 'pdf') state.pdfReturnTab = state.activeTab;
        state.pdfPage = Number(target.dataset.openPdfPage) || 1;
        setTab('pdf');
        return;
      }
      if (target.id === 'btn-pdf-return' && state.pdfReturnTab) {
        const ret = state.pdfReturnTab;
        state.pdfReturnTab = null;
        setTab(ret);
        return;
      }
      if (target.id === 'btn-pdf-jump') {
        const inp = document.getElementById('pdf-page-input');
        state.pdfPage = Math.max(1, Math.min(528, Number(inp?.value) || 1));
        render();
        return;
      }
      if (target.dataset.zoomSrc) {
        openImageModal(target.dataset.zoomSrc);
        return;
      }
      if (target.dataset.toggleBookmark) {
        toggleBookmark(target.dataset.toggleBookmark);
        render();
        return;
      }
      if (target.dataset.toggleFlag) {
        const qid = target.dataset.toggleFlag;
        if (state.exam.flagged[qid]) delete state.exam.flagged[qid];
        else state.exam.flagged[qid] = true;
        render();
        return;
      }
      if (target.dataset.pdfMode) {
        const want = target.dataset.pdfMode;
        const curQ3 = state.activeTab === 'practice'
          ? state.practice.list[state.practice.currentIdx]
          : getExamQuestions(state.exam.examNo)[state.exam.currentIdx];
        if (!curQ3) return;
        if (want === 'explain' && !isSolvedInCurrentView(curQ3)) {
          // 아직 안 푼 문항: 해설 페이지는 답을 고른 뒤에만 보여준다
          state.exam.pdfMode = 'pdf';
          setExamPdfPage(curQ3, pdfPagesOf(curQ3).question);
          return;
        }
        state.exam.pdfMode = want === 'explain' ? 'explain' : 'pdf';
        state.exam.pdfQ = curQ3.id;
        state.exam.pdfPage = 0;
        setExamPdfPage(curQ3, want === 'explain' ? pdfPagesOf(curQ3).explanation : pdfPagesOf(curQ3).question);
        const panel = document.getElementById('exam-pdf-badge');
        const curMode = want === 'explain' ? '해설' : '문제';
        if (panel) panel.textContent = `${curMode} ${want === 'explain' ? pdfPagesOf(curQ3).explanation : pdfPagesOf(curQ3).question}쪽`;
        return;
      }
      if (target.dataset.choice && target.dataset.qId) {
        answerChoice(target.dataset.qId, Number(target.dataset.choice));
        return;
      }
      if (target.dataset.qPdf) {
        const q = state.questions.find((x) => x.id === target.dataset.qPdf);
        if (q) {
          state.exam.pdfMode = 'pdf';
          state.exam.pdfQ = q.id;
          setExamPdfPage(q, pdfPagesOf(q).theory);
        }
        return;
      }
      if (target.dataset.secNav) {
        // 오른쪽 PDF 패널에서 같은 장의 이전/다음 단원으로 이동
        const curQ2 = state.activeTab === 'practice'
          ? state.practice.list[state.practice.currentIdx]
          : getExamQuestions(state.exam.examNo)[state.exam.currentIdx];
        if (!curQ2) return;
        const secs = secsOfChapter(curQ2.section_id);
        const i = secs.findIndex((x) => x.section_id === curQ2.section_id);
        const j = i + Number(target.dataset.secNav);
        if (i < 0 || j < 0 || j >= secs.length) return;
        setExamPdfPage(curQ2, secs[j].start_page);
        return;
      }
      if (target.dataset.examPdfPage) {
        const curQ = state.activeTab === 'practice'
          ? state.practice.list[state.practice.currentIdx]
          : getExamQuestions(state.exam.examNo)[state.exam.currentIdx];
        if (curQ) setExamPdfPage(curQ, target.dataset.examPdfPage);
        return;
      }
      if (target.id === 'btn-exam-pdf-go') {
        const curQ = state.activeTab === 'practice'
          ? state.practice.list[state.practice.currentIdx]
          : getExamQuestions(state.exam.examNo)[state.exam.currentIdx];
        const v = Number((document.getElementById('exam-pdf-input') || {}).value);
        if (curQ && v) setExamPdfPage(curQ, v);
        return;
      }
      if (target.dataset.omrIdx !== undefined) {
        state.exam.currentIdx = Number(target.dataset.omrIdx);
        render();
        return;
      }
      if (target.dataset.omrFilter) {
        state.exam.omrFilter = target.dataset.omrFilter;
        render();
        return;
      }
      if (target.id === 'btn-exam-prev' && state.exam.currentIdx > 0) {
        state.exam.currentIdx -= 1;
        render();
        return;
      }
      if (target.id === 'btn-exam-next') {
        state.exam.currentIdx += 1;
        render();
        return;
      }
      if (target.id === 'btn-submit-exam') {
        const unanswered = 60 - Object.keys(state.exam.answers).length;
        if (unanswered > 0 && !confirm(`아직 풀지 않은 문항이 ${unanswered}개 있습니다. 제출하고 채점할까요?`)) {
          return;
        }
        submitExam();
        return;
      }
      if (target.id === 'btn-exit-exam') {
        stopExamTimer();
        state.exam.started = false;
        render();
        return;
      }
      if (target.dataset.pMode) {
        state.practice.mode = target.dataset.pMode;
        rebuildPracticeList();
        render();
        return;
      }
      if (target.id === 'btn-prac-prev' && state.practice.currentIdx > 0) {
        state.practice.currentIdx -= 1;
        render();
        return;
      }
      if (target.id === 'btn-prac-next') {
        state.practice.currentIdx += 1;
        render();
        return;
      }
      if (target.dataset.selectSec) {
        const sid = target.dataset.selectSec;
        state.theoryView.sectionId = sid;
        render();
        ensureSection(sid).then((sec) => {
          if (sec && !sec._stub) render();
        }).catch(showDataError);
        return;
      }
      if (target.dataset.sumTab) {
        state.summaryView.subTab = target.dataset.sumTab;
        render();
        return;
      }
      if (target.dataset.sumCat) {
        state.summaryView.category = target.dataset.sumCat;
        render();
        return;
      }
      if (target.id === 'btn-toggle-reveal') {
        state.summaryView.revealAll = !state.summaryView.revealAll;
        render();
        return;
      }
      if (target.hasAttribute('data-cloze')) {
        target.classList.toggle('revealed');
        return;
      }
      if (target.id === 'btn-export-backup') {
        exportBackup();
        return;
      }
      if (target.id === 'btn-import-backup') {
        document.getElementById('backup-file-input').click();
        return;
      }
      if (target.id === 'btn-reset-progress') {
        if (confirm('모든 학습 기록과 오답노트, 모의고사 점수를 초기화할까요?')) {
          state.progress = normalizeProgress(null);
          saveProgress();
          render();
        }
      }
    });

    // Drawer body page navigation & zoom images
    document.getElementById('drawer-body').addEventListener('click', (e) => {
      const secBtn = e.target.closest('[data-drawer-sec]');
      if (secBtn) {
        openTheoryDrawer(secBtn.dataset.drawerSec);
        return;
      }
      const pageBtn = e.target.closest('[data-drawer-page]');
      if (pageBtn) {
        state.drawerStartPage = Number(pageBtn.dataset.drawerPage) || 1;
        renderDrawerBody();
        return;
      }
      const btn = e.target.closest('[data-zoom-src]');
      if (btn) openImageModal(btn.dataset.zoomSrc);
    });

    // Change / Input handlers
    document.getElementById('app-main').addEventListener('change', (e) => {
      if (e.target.id === 'practice-ch-select') {
        state.practice.chapterId = e.target.value;
        rebuildPracticeList();
        render();
      }
      if (e.target.id === 'theory-pdf-jump') {
        // 이론 탭: 현재 화면의 PDF iframe만 해당 단원 페이지로 이동
        const sec = secsOfChapter(state.theoryView.sectionId);
        const hit = sec.find((x) => x.section_id === e.target.value);
        if (hit) {
          state.theoryView.sectionId = hit.section_id;
          state.theoryView.mode = 'pdf';
          render();
        }
      }
    });
    document.getElementById('app-main').addEventListener('input', (e) => {
      if (e.target.id === 'theory-search') {
        const pos = e.target.selectionStart;
        state.theoryView.search = e.target.value;
        render();
        const inp = document.getElementById('theory-search');
        if (inp) {
          inp.focus();
          inp.setSelectionRange(pos, pos);
        }
      } else if (e.target.id === 'glossary-search') {
        const pos = e.target.selectionStart;
        state.summaryView.search = e.target.value;
        render();
        const inp = document.getElementById('glossary-search');
        if (inp) {
          inp.focus();
          inp.setSelectionRange(pos, pos);
        }
      }
    });
  }

  // ---------- Bootstrap ----------
  async function init() {
    loadProgress();
    bindEvents();
    try {
      const [qRes, tRes, sRes] = await Promise.all([
        fetch('data/questions.json'),
        fetch('data/theory/theory_index.json'),
        fetch('data/summary.json'),
      ]);
      if (!qRes.ok || !tRes.ok || !sRes.ok) {
        throw new Error('데이터 파일을 불러올 수 없습니다.');
      }
      state.questions = await qRes.json();
      state.theory = await loadTheoryIndex(tRes);
      state.summary = await sRes.json();
      updateHeaderProgress();
      setTab('home');
    } catch (err) {
      document.getElementById('app-main').innerHTML = `
        <div class="max-w-lg mx-auto rounded-2xl border border-rose-200 bg-rose-50 p-6 text-center text-rose-900">
          <h2 class="font-bold text-base mb-1">데이터 로드 실패</h2>
          <p class="text-xs leading-relaxed">${esc(err.message)}<br/>로컬에서는 <code>python3 -m http.server 8000</code>으로 실행 후 접속해주세요.</p>
        </div>
      `;
    }
  }

  // ---------- Theory: 장별 지연 로딩 ----------
  const CHAPTER_CACHE = new Map(); // chapter_id -> Promise

  async function loadTheoryIndex(res) {
    const idx = await res.json();
    const sections = {};
    // 알려진 절(문항의 section_id)은 인덱스의 start_page로 최소 정보 선확보
    // (질문 카드에서 절 제목을 바로 보여주기 위함)
    for (const ch of idx.chapters) {
      for (const sec of ch.sections) {
        sections[sec.section_id] = {
          section_id: sec.section_id,
          chapter_id: ch.chapter_id,
          title: sec.title,
          start_page: sec.start_page,
          end_page: sec.end_page,
          blocks: [],
          images: [],
          flow: [],
          _stub: true,
        };
      }
    }
    // build_*.py 는 section_ids 를, 인덱스는 sections 배열을 쓴다 → 둘 다 채운다
    const chapters = idx.chapters.map((ch) => ({
      ...ch,
      section_ids: ch.sections.map((sec) => sec.section_id),
    }));
    return { chapters, sections, _loaded: new Set(), _index: idx };
  }

  // 장 하나를 받아 state.theory.sections를 실제 내용으로 채운다
  function loadChapter(chapterId) {
    if (!state.theory._index) return Promise.resolve();
    if (state.theory._loaded.has(String(chapterId))) return Promise.resolve();
    const key = String(chapterId);
    if (!CHAPTER_CACHE.has(key)) {
      const ch = state.theory.chapters.find((c) => String(c.chapter_id) === key);
      const file = (ch && ch.file) || `data/theory/ch${key}.json`;
      CHAPTER_CACHE.set(
        key,
        fetch(file)
          .then((r) => {
            if (!r.ok) throw new Error(`이론 데이터(ch${key})를 불러올 수 없습니다.`);
            return r.json();
          })
          .then((d) => {
            Object.assign(state.theory.sections, d.sections);
            state.theory._loaded.add(key);
          })
          .catch((err) => {
            CHAPTER_CACHE.delete(key);
            throw err;
          })
      );
    }
    return CHAPTER_CACHE.get(key);
  }

  async function ensureSection(sectionId) {
    const sec = state.theory.sections[sectionId];
    if (!sec) return null;
    if (!sec._stub) return sec;
    await loadChapter(sec.chapter_id);
    return state.theory.sections[sectionId] || null;
  }

  init();
})();
