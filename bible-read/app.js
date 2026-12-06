(() => {
  // =========================================================
  // 0) Core Utils / Constants
  // =========================================================
  let currentBibleCtx = null;
  const DAY_MIN = 1;

  const qs = (sel) => $(sel);
  const clamp = (n, min, max) => Math.min(Math.max(n, min), max);
  const nowIso = () => new Date().toISOString();

  const safeJSON = {
    read(key, fallback) {
      try {
        const raw = localStorage.getItem(key);
        if (!raw) return fallback;
        return JSON.parse(raw);
      } catch (_) {
        return fallback;
      }
    },
    write(key, value) {
      localStorage.setItem(key, JSON.stringify(value));
    },
  };

  // HTML escape helpers
  const escapeHTML = (s) =>
    String(s)
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#39;");

  const escapeAttr = (s) => escapeHTML(s).replaceAll("`", "&#96;");

  // =========================================================
  // GOODTV 공식 플레이어
  const BIBLE_AUDIO_KEY = "bibleRead:audio:v1";

  const getAUDIO = () =>
    safeJSON.read(BIBLE_AUDIO_KEY, {
      open: false,
    });

  const setAUDIO = (o) => safeJSON.write(BIBLE_AUDIO_KEY, o);

  let player = null;
  let session = 0;
  let queue = [];
  let wholeDay = false;
  let position = 0;
  let repeat = false;
  let timer = null;
  let readyTimer = null;
  let playerApi = null;

  const chapterClip = (item) => {
    const book = GOODTV_CHAPTERS[item.bookNum];
    if (!book) return null;
    const start = book.starts[item.chapter - 1];
    const end = item.chapter === book.starts.length ? book.duration : book.starts[item.chapter];
    return Number.isInteger(start) && Number.isInteger(end) && end > start
      ? { videoId: book.video, startSeconds: start, endSeconds: end }
      : null;
  };

  const loadPlayerApi = () => {
    if (window.YT?.Player) return Promise.resolve(window.YT);
    if (!playerApi) {
      playerApi = new Promise((resolve, reject) => {
        const script = document.createElement("script");
        const fail = () => {
          clearTimeout(timeout);
          script.remove();
          playerApi = null;
          reject(new Error("YouTube 플레이어 로드 실패"));
        };
        const timeout = setTimeout(fail, 15000);
        window.onYouTubeIframeAPIReady = () => {
          clearTimeout(timeout);
          resolve(window.YT);
        };
        script.onerror = fail;
        script.src = "https://www.youtube.com/iframe_api";
        document.head.append(script);
      });
    }
    return playerApi;
  };

  const stopPlayer = () => {
    session++;
    clearTimeout(readyTimer);
    clearInterval(timer);
    timer = null;
    if (player) player.destroy();
    player = null;
    qs("#goodtv-player-wrap").empty().addClass("hidden");
  };

  const setChapterLink = (item) => {
    const book = GOODTV_CHAPTERS[item.bookNum];
    const start = book?.starts[item.chapter - 1];
    qs("#goodtv-youtube").toggleClass("hidden", !Number.isInteger(start)).removeAttr("href");
    if (Number.isInteger(start)) {
      qs("#goodtv-youtube").attr("href", `https://www.youtube.com/watch?v=${book.video}&t=${start}s`);
    }
    qs("#goodtv-official").attr("href", `https://goodtvbible.goodtv.co.kr/onbibleread/0/${item.bookNum}/${item.chapter}`)
      .text(`GOODTV에서 ${item.short}${item.chapter} 듣기 ↗`).removeClass("hidden");
  };

  const showPosition = () => {
    const item = queue[position];
    if (!item) return;
    setChapterLink(item);
    qs("#goodtv-day-status").text(`${item.short}${item.chapter} · ${position + 1}/${queue.length}`);
  };

  const resetGoodtvStateKeepPanel = () => {
    stopPlayer();
    queue = [];
    position = 0;
    wholeDay = false;
    currentBibleCtx = null;
    qs("#goodtv-play-range, #goodtv-day-status").text("");
    qs("#goodtv-official, #goodtv-youtube").removeAttr("href").addClass("hidden");
    qs("#goodtv-play").prop("disabled", true).removeClass("hidden");
  };

  const playSelection = async (state, resumeAt = null, autoplay = true, recoverSeek = false, keepMuted = false) => {
    stopPlayer();
    const active = session;
    const first = queue[position];
    if (!first) return;
    showPosition();
    const clip = chapterClip(first);
    const fail = () => {
      if (session !== active) return;
      stopPlayer();
      qs("#goodtv-play").removeClass("hidden").prop("disabled", false);
      qs("#goodtv-day-status").text("앱에서 재생할 수 없어요. 아래 링크에서 이어서 들어 주세요.");
    };
    if (!clip) {
      qs("#goodtv-play").addClass("hidden");
      qs("#goodtv-day-status").text("이 장은 아래 GOODTV 링크에서 들을 수 있어요.");
      return;
    }

    // 같은 영상에서 이어지는 장은 한 구간으로 재생해 장 사이에 끊김이 없게 한다.
    let last = position;
    let end = clip.endSeconds;
    while (last + 1 < queue.length && !repeat) {
      const next = chapterClip(queue[last + 1]);
      if (!next || next.videoId !== clip.videoId || next.startSeconds !== end) break;
      end = next.endSeconds;
      last++;
    }
    const firstIndex = position;
    const start = resumeAt != null && resumeAt >= clip.startSeconds && resumeAt < clip.endSeconds
      ? Math.floor(resumeAt) : clip.startSeconds;
    renderBibleModalForChapter(first);
    qs("#goodtv-play").prop("disabled", true);
    qs("#goodtv-day-status").text("공식 플레이어 여는 중…");
    try {
      const yt = await loadPlayerApi();
      if (session !== active) return;
      const host = document.createElement("div");
      qs("#goodtv-player-wrap").removeClass("hidden").append(host);
      qs("#goodtv-play").addClass("hidden");
      let started = false;
      let seekingStart = recoverSeek;
      const finish = () => {
        if (session !== active) return;
        if (position < last) wholeDay = false;
        if (!repeat) position = last + 1;
        if (position < queue.length) {
          playSelection(state);
          return;
        }
        stopPlayer();
        position = 0;
        setChapterLink(queue[0]);
        qs("#goodtv-day-status").text("선택한 분량 재생 완료 ✓");
        qs("#goodtv-play").removeClass("hidden").prop("disabled", false);
        if (wholeDay) { markSelectedDayDone(state); render(state); }
      };
      const sync = () => {
        if (session !== active || !player || !started) return;
        const time = player.getCurrentTime();
        if (seekingStart) {
          if (time < start) return;
          seekingStart = false;
          if (!keepMuted) player.unMute();
        }
        // seekTo 이후에도 선택한 마지막 장의 끝을 지킨다.
        if (recoverSeek && time >= end) {
          finish();
          return;
        }
        let index = firstIndex;
        while (index < last && time >= chapterClip(queue[index + 1]).startSeconds) index++;
        if (index === position) return;
        if (index > position + 1) wholeDay = false;
        position = index;
        showPosition();
        const item = queue[position];
        renderBibleModalForChapter(item);
      };
      readyTimer = setTimeout(fail, 15000);
      player = new yt.Player(host, {
        host: "https://www.youtube-nocookie.com",
        width: "100%", height: "210", videoId: clip.videoId,
        playerVars: { start: recoverSeek ? 0 : start, end, autoplay: autoplay && !recoverSeek ? 1 : 0, playsinline: 1, origin: location.origin },
        events: {
          onReady: () => {
            if (session !== active) return;
            clearTimeout(readyTimer);
            showPosition();
            timer = setInterval(sync, recoverSeek ? 100 : 350);
            if (recoverSeek) player.mute();
            if (qs("#goodtv-audio-panel").hasClass("hidden")) player.pauseVideo?.();
            else if (recoverSeek && autoplay) player.playVideo();
          },
          onAutoplayBlocked: () => {
            if (session === active) qs("#goodtv-day-status").text("영상의 ▶ 버튼을 눌러 주세요.");
          },
          onError: (event) => {
            if (session !== active) return;
            // 일부 긴 영상은 지정 시각에서 처음 열 때 HTML5 오류 5를 반환한다.
            if (event.data === 5 && !started && !recoverSeek && start > 0) {
              playSelection(state, start, autoplay, true, event.target.isMuted());
            } else {
              fail();
            }
          },
          onStateChange: (event) => {
            if (session !== active) return;
            if (event.data === yt.PlayerState.PLAYING) {
              if (seekingStart && !started) player.seekTo(start, true);
              started = true;
              showPosition();
              return;
            }
            if (event.data !== yt.PlayerState.ENDED || !started) return;
            if (seekingStart) fail();
            else finish();
          },
        },
      });
    } catch (_) { fail(); }
  };

  const bindGoodtvControls = (state) => {
    qs("#goodtv-play").on("click", () => playSelection(state));
    qs("#goodtv-repeat").on("click", () => {
      repeat = !repeat;
      qs("#goodtv-repeat").attr("aria-pressed", String(repeat)).toggleClass("bg-blue-100 dark:bg-blue-900", repeat);
      if (player) playSelection(state, player.getCurrentTime?.(), player.getPlayerState?.() !== 2);
    });
  };

  const toggleGoodtvPanel = async () => {
    const $panel = qs("#goodtv-audio-panel");
    if (!$panel.length) return;

    const willOpen = $panel.hasClass("hidden");

    const cur = getAUDIO();
    setAUDIO({ ...cur, open: willOpen });

    if (willOpen) {
      $panel.removeClass("hidden");
      qs("#open-label").text("▲");
    } else {
      $panel.addClass("hidden");
      qs("#open-label").text("▼");
      if (player) player.pauseVideo?.();
    }
  };

  const verseLabel = (v) => v.end > v.p ? v.p + "–" + v.end : String(v.p);

  const versesInRange = (verses, start, end) => start == null ? verses :
    verses.filter((verse) => verse.end >= start && verse.p <= end);

  const renderBibleModalForChapter = async ({
    bookNum,
    chapter,
    short, vStart, vEnd,
  }) => {
    const active = session;
    // 모달이 열려있을 때만 동기화
    const $modal = qs("#bible-modal");
    if (!$modal.length || $modal.hasClass("hidden")) return;

    try {
      const idx = await loadBibleDb();
      if (active !== session) return;
      const longLabel = idx.bookToLong.get(bookNum) || `${bookNum}권`;
      const shortLabel = idx.bookToShort?.get(bookNum) || longLabel.slice(0, 1);

      qs("#bible-modal-title").text((short || shortLabel) + chapter);
      qs("#bible-modal-subtitle").text(`${longLabel} ${chapter}장` + (vStart == null ? "" : ` ${vStart}–${vEnd}절`));

      const $body = qs("#bible-modal-body");
      const verses = versesInRange(idx.bcToVerses.get(`${bookNum}:${chapter}`) || [], vStart, vEnd);

      const html = `
        <div class="mb-5">
          <div class="font-extrabold text-gray-900 dark:text-gray-100">${escapeHTML(
            longLabel
          )} ${chapter}장</div>
          <div class="mt-2 space-y-2">
            ${
              verses.length
                ? verses
                    .map(
                      (v) => `
                        <div class="flex gap-2">
                          <div class="shrink-0 w-7 text-right text-xs text-gray-400 pt-[2px]">${escapeHTML(verseLabel(v))}</div>
                          <div class="text-gray-900 dark:text-gray-100">${escapeHTML(
                            v.s
                          )}</div>
                        </div>
                      `
                    )
                    .join("")
                : `<div class="text-sm text-gray-500">본문 데이터가 없어요.</div>`
            }
          </div>
        </div>
      `;
      $body.html(html);
    } catch (e) {
      // 본문 동기화 실패는 치명적이 아니므로 조용히
      console.warn("renderBibleModalForChapter failed", e);
    }
  };

  // =========================================================
  // 2.5) GOODTV "선택한 Day 분량 이어듣기" (Day Queue)
  // =========================================================
  const markSelectedDayDone = (state) => {
    try {
      const p2 = loadProgress();
      const cycle = Number(state.cycle || 1);
      const day = Number(state.selectedDay || 1);
      ensureCycle(p2, cycle);

      // 이미 완료면 유지
      if (!p2.cycles[String(cycle)].completed) p2.cycles[String(cycle)].completed = {};
      if (!p2.cycles[String(cycle)].completed[String(day)]) {
        p2.cycles[String(cycle)].completed[String(day)] = true;

        if (p2.cycles[String(cycle)].startedAt === null)
          p2.cycles[String(cycle)].startedAt = nowIso();

        const doneCount = countDone(p2.cycles[String(cycle)].completed);
        if (doneCount >= state.days) p2.cycles[String(cycle)].finishedAt = nowIso();
      }
      saveProgress(p2);
    } catch (e) {
      console.warn("markSelectedDayDone failed", e);
    }
  };

  const buildGoodtvDayQueue = async (state) => {
    const entry = state?.PLAN?.[state.selectedDay - 1];
    const readings = Array.isArray(entry?.readings) ? entry.readings : [];
    if (!readings.length) return [];

    const idx = await loadBibleDb(); // short -> bookNum 매핑
    const out = [];

    for (const token of readings) {
      const parsed = parseReadingToken(token);
      if (!parsed) continue;

      const bookNum = idx.shortToBook.get(parsed.short);
      if (!bookNum) continue;
      const parts = expandWholeBookParts(parsed, idx, bookNum);

      // parts를 chapter 단위로 확장
      for (const part of parts) {
        for (let ch = part.chStart; ch <= part.chEnd; ch++) {
          out.push({ token, short: parsed.short, bookNum, chapter: ch, vStart: part.vStart, vEnd: part.vEnd });
        }
      }
    }
    return out;
  };

  const buildGoodtvRemainingQueue = async (state) => {
    const ctx = currentBibleCtx;
    const queue = await buildGoodtvDayQueue(state);
    const sameChapter = (item) => item.bookNum === ctx?.bookNum && item.chapter === ctx?.chapter &&
      (item.vStart ?? null) === ctx?.vStart && (item.vEnd ?? null) === ctx?.vEnd;
    let start = queue.findIndex((item) => sameChapter(item) && item.token === ctx?.token);
    // 장 범위는 화면에서 개별 장 토큰으로 펼쳐진다.
    if (start < 0) start = queue.findIndex(sameChapter);
    return start < 0 ? [] : queue.slice(start);
  };

  // 3) Confetti FX (site.js wrapper optional)
  // =========================================================
  const prefersReducedMotion = () =>
    typeof matchMedia === "function" &&
    matchMedia("(prefers-reduced-motion: reduce)").matches;

  const fxSmall = () => {
    if (prefersReducedMotion()) return;
    if (window.SiteFX?.burstSmall) return window.SiteFX.burstSmall();
    if (typeof window.confetti === "function") {
      try {
        window.confetti({
          particleCount: 60,
          spread: 70,
          startVelocity: 35,
          origin: { y: 0.75 },
        });
      } catch (_) {}
    }
  };

  const fxBig = () => {
    if (prefersReducedMotion()) return;
    if (window.SiteFX?.burstBig) return window.SiteFX.burstBig();
    if (typeof window.confetti === "function") {
      try {
        window.confetti({
          particleCount: 160,
          spread: 110,
          startVelocity: 55,
          origin: { y: 0.65 },
        });
        setTimeout(() => {
          window.confetti({
            particleCount: 120,
            spread: 90,
            startVelocity: 45,
            origin: { y: 0.65 },
          });
        }, 180);
      } catch (_) {}
    }
  };

  // =========================================================
  // 4) Bible DB (bible_db.json) - Index + Loader
  // =========================================================
  const BIBLE_DB_URL = "/data/bible_db.json";
  let __bibleDbPromise = null;
  let __bibleIndex = null;

  const buildBibleIndex = (rows) => {
    const shortToBook = new Map();
    const bookToLong = new Map();
    const bookToShort = new Map();
    const bookToMaxChapter = new Map();
    const bcToVerses = new Map(); // "book:chapter" -> [{p,s}]

    for (const r of rows) {
      if (!shortToBook.has(r.short_label)) shortToBook.set(r.short_label, r.book);
      if (!bookToLong.has(r.book)) bookToLong.set(r.book, r.long_label);
      if (!bookToShort.has(r.book)) bookToShort.set(r.book, r.short_label);
      bookToMaxChapter.set(
        r.book,
        Math.max(Number(bookToMaxChapter.get(r.book) || 0), Number(r.chapter || 0))
      );

      const key = `${r.book}:${r.chapter}`;
      if (!bcToVerses.has(key)) bcToVerses.set(key, []);
      bcToVerses.get(key).push({ p: r.paragraph, end: r.paragraphEnd ?? r.paragraph, s: r.sentence });
    }

    return { shortToBook, bookToLong, bookToShort, bookToMaxChapter, bcToVerses };
  };

  const loadBibleDb = async () => {
    if (__bibleIndex) return __bibleIndex;

    if (!__bibleDbPromise) {
      __bibleDbPromise = fetch(BIBLE_DB_URL, { cache: "no-cache" })
        .then((r) => {
          if (!r.ok) throw new Error(`bible_db.json 로드 실패 (${r.status})`);
          return r.json();
        })
        .then((json) => {
          const rows = Array.isArray(json?.Bible) ? json.Bible : [];
          __bibleIndex = buildBibleIndex(rows);
          return __bibleIndex;
        });
    }

    return __bibleDbPromise;
  };

  // =========================================================
  // 5) Bible Token Parser + Modal Renderer
  // =========================================================
  // "에9,10" / "눅1:1-38" / "시119:1-24" / "창9-10" / "창1~2" / "옵" 지원
  const parseReadingToken = (token) => {
    const raw = String(token || "").trim();
    if (!raw) return null;

    const m = raw.match(/^([가-힣]+)\s*(.*)$/);
    if (!m) return null;

    const short = m[1].trim();
    const rest = m[2].trim();
    if (!rest) return { short, parts: [], wholeBook: true };

    const segs = rest.split(/\s*,\s*/).filter(Boolean);
    if (!segs.length) return null;

    const parts = [];

    for (const seg of segs) {
      if (seg.includes(":")) {
        const mm = seg.match(/^(\d+)\s*:\s*(\d+)(?:\s*[~-]\s*(\d+))?$/);
        if (!mm) return null;
        const ch = Number(mm[1]);
        const vStart = Number(mm[2]);
        const vEnd = mm[3] ? Number(mm[3]) : vStart;
        if (![ch, vStart, vEnd].every(Number.isFinite)) return null;

        parts.push({
          chStart: ch,
          chEnd: ch,
          vStart: Math.min(vStart, vEnd),
          vEnd: Math.max(vStart, vEnd),
        });
        continue;
      }

      const mm = seg.match(/^(\d+)(?:\s*[~-]\s*(\d+))?$/);
      if (!mm) return null;
      const chStart = Number(mm[1]);
      const chEnd = mm[2] ? Number(mm[2]) : chStart;
      if (![chStart, chEnd].every(Number.isFinite)) return null;

      parts.push({
        chStart: Math.min(chStart, chEnd),
        chEnd: Math.max(chStart, chEnd),
      });
    }

    parts.sort(
      (a, b) => a.chStart - b.chStart || (a.vStart ?? 0) - (b.vStart ?? 0)
    );

    return { short, parts, wholeBook: false };
  };

  const expandWholeBookParts = (parsed, idx, bookNum) => {
    if (!parsed?.wholeBook) return parsed?.parts || [];
    const maxChapter = Number(idx?.bookToMaxChapter?.get(bookNum) || 0);
    if (!Number.isFinite(maxChapter) || maxChapter < 1) return [];
    return [{ chStart: 1, chEnd: maxChapter }];
  };

  const expandReadingItemsForDisplay = (readings) => {
    const source = Array.isArray(readings) ? readings : [];
    const out = [];

    for (const token of source) {
      const rawToken = String(token || "").trim();
      if (!rawToken) continue;

      const parsed = parseReadingToken(rawToken);
      if (!parsed || parsed.wholeBook || !Array.isArray(parsed.parts) || !parsed.parts.length) {
        out.push({ token: rawToken, label: rawToken });
        continue;
      }

      for (const part of parsed.parts) {
        if (part.vStart != null) {
          const verseLabel =
            part.vStart === part.vEnd
              ? `${parsed.short}${part.chStart}:${part.vStart}`
              : `${parsed.short}${part.chStart}:${part.vStart}-${part.vEnd}`;
          out.push({ token: verseLabel, label: verseLabel });
          continue;
        }

        for (let ch = part.chStart; ch <= part.chEnd; ch++) {
          out.push({
            token: `${parsed.short}${ch}`,
            label: `${parsed.short}${ch}`,
          });
        }
      }
    }

    return out;
  };

  const renderReadingsHTML = (readings) => {
    const items = expandReadingItemsForDisplay(readings);
    if (!items.length) {
      return `<span class="text-gray-500 dark:text-gray-300">(데이터 준비중)</span>`;
    }

    return `
      <div class="w-full flex flex-wrap items-center gap-2 gap-y-3">
        ${items
          .map(
            (item) => `
              <span class="inline-flex items-center gap-1">
                <button type="button"
                  class="reading-ref inline-flex items-center rounded-lg bg-blue-50 px-2 py-1 text-blue-800 font-semibold hover:bg-blue-100 active:scale-[0.99]"
                  data-ref="${escapeAttr(item.token)}">
                  ${escapeHTML(item.label)}
                </button>
              </span>
            `
          )
          .join(`<span class="text-gray-300">·</span>`)}
      </div>
    `;
  };

  const closeBibleModal = () => {
    // ✅ 모달 닫으면 GOODTV도 정리
    resetGoodtvStateKeepPanel(); // ✅ (패널 유지)
    qs("#bible-modal").addClass("hidden");
    window.SiteOverlay?.close("bible-modal");
  };

  const openBibleModal = async (token, state) => {
    // ✅ 새 토큰(구절) 열 때: 패널은 유지하되 상태 초기화
    resetGoodtvStateKeepPanel(); // ✅

    const modalSession = session;
    const cfg = getAUDIO();
    qs("#goodtv-audio-panel").toggleClass("hidden", !cfg.open);
    qs("#open-label").text(cfg.open ? "▲" : "▼");

    const parsed = parseReadingToken(token);

    qs("#bible-modal").removeClass("hidden");
    qs("#bible-modal-title").text(token || "성경");
    qs("#bible-modal-subtitle").text("");
    window.SiteOverlay?.open("bible-modal", closeBibleModal);

    const $body = qs("#bible-modal-body");
    $body.html(`<div class="text-sm text-gray-500">불러오는 중…</div>`);

    if (!parsed) {
      qs("#bible-modal-subtitle").text("지원되지 않는 표기");
      $body.html(
        `<div class="text-sm text-gray-600">"${escapeHTML(
          token
        )}" 표기는 아직 지원하지 않아요.</div>`
      );
      return;
    }

    try {
      const idx = await loadBibleDb();
      if (session !== modalSession) return;
      const bookNum = idx.shortToBook.get(parsed.short);
      const parts = expandWholeBookParts(parsed, idx, bookNum);
      const firstPart = parts?.[0];
      const firstChapter = firstPart?.chStart;

      currentBibleCtx = {
        token,
        bookNum: bookNum,
        chapter: firstChapter || 1,
        vStart: firstPart?.vStart ?? null,
        vEnd: firstPart?.vEnd ?? null,
      };

      if (!bookNum) {
        qs("#bible-modal-subtitle").text("책을 찾을 수 없음");
        $body.html(
          `<div class="text-sm text-gray-600">"${escapeHTML(
            parsed.short
          )}" 약어를 성경DB에서 찾지 못했어요.</div>`
        );
        return;
      }

      const longLabel = idx.bookToLong.get(bookNum) || parsed.short;

      const labelParts = parts.map((p) => {
        const ch = p.chStart === p.chEnd ? `${p.chStart}` : `${p.chStart}~${p.chEnd}`;
        if (p.vStart != null) return `${p.chStart}:${p.vStart}-${p.vEnd}`;
        return ch;
      });

      qs("#bible-modal-subtitle").text(
        parsed.wholeBook ? `${longLabel} 전체` : `${longLabel} ${labelParts.join(", ")}`
      );

      let html = "";

      for (const part of parts) {
        for (let ch = part.chStart; ch <= part.chEnd; ch++) {
          const verses = versesInRange(idx.bcToVerses.get(`${bookNum}:${ch}`) || [], part.vStart, part.vEnd);

          html += `
            <div class="mb-5">
              <div class="font-extrabold text-gray-900 dark:text-gray-100">${escapeHTML(
                longLabel
              )} ${ch}장</div>
              <div class="mt-2 space-y-2">
                ${
                  verses.length
                    ? verses
                        .map(
                          (v) => `
                            <div class="flex gap-2">
                              <div class="shrink-0 w-7 text-right text-xs text-gray-400 pt-[2px]">${escapeHTML(verseLabel(v))}</div>
                              <div class="text-gray-900 dark:text-gray-100">${escapeHTML(
                                v.s
                              )}</div>
                            </div>
                          `
                        )
                        .join("")
                    : `<div class="text-sm text-gray-500">본문 데이터가 없어요.</div>`
                }
              </div>
            </div>
          `;
        }
      }

      $body.html(html || `<div class="text-sm text-gray-500">표시할 내용이 없어요.</div>`);

      const remaining = await buildGoodtvRemainingQueue(state);
      const dayQueue = await buildGoodtvDayQueue(state);
      if (session !== modalSession || !remaining.length) return;
      queue = remaining;
      wholeDay = remaining.length === dayQueue.length;
      const first = queue[0];
      const last = queue[queue.length - 1];
      qs("#goodtv-play-range").text(first === last ? first.short + first.chapter : first.short + first.chapter + " ~ " + last.short + last.chapter);
      if (remaining.some((item) => item.vStart != null)) qs("#goodtv-play-range").append(" · 음원은 장 전체");
      const embedded = !!chapterClip(first);
      qs("#goodtv-play").prop("disabled", !embedded).toggleClass("hidden", !embedded);
      if (!embedded) qs("#goodtv-day-status").text("이 장은 아래 GOODTV 링크에서 들을 수 있어요.");
      setChapterLink(first);
    } catch (e) {
      if (session !== modalSession) return;
      qs("#bible-modal-subtitle").text("로드 오류");
      $body.html(
        `<div class="text-sm text-red-600">본문을 불러오지 못했어요. (오프라인이거나 파일 경로를 확인해 주세요)</div>`
      );
      console.error(e);
    }
  };

  // =========================================================
  // 6) Progress / Options / Plan
  // =========================================================
  const STORAGE_KEY = "bibleRead:progress:v2";
  const OPT_KEY = "bibleRead:options:v1";

  const loadProgress = () => {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) return JSON.parse(raw);
    } catch {}
    return { activeCycle: 1, cycles: {} };
  };

  const saveProgress = (p) => localStorage.setItem(STORAGE_KEY, JSON.stringify(p));

  const ensureCycle = (p, cycle) => {
    const k = String(cycle);
    if (!p.cycles[k]) p.cycles[k] = { completed: {}, startedAt: null, finishedAt: null };
    return p;
  };

  const countDone = (completedMap) =>
    Object.values(completedMap || {}).filter(Boolean).length;

  const loadOptions = () => {
    try {
      const raw = localStorage.getItem(OPT_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        return {
          autoNextAfterDoneSelection: true,
          keepScreenAwake: true,
          ...parsed,
          autoNextAfterDoneSelection: true,
        };
      }
    } catch {}
    return { autoNextAfterDoneSelection: true, keepScreenAwake: true };
  };

  const saveOptions = (opt) => localStorage.setItem(OPT_KEY, JSON.stringify(opt));

  const applyWakeLockOption = async (enabled) => {
    try {
      if (!window.SiteWakeLock?.setEnabled) return;
      await window.SiteWakeLock.setEnabled(!!enabled);
    } catch (_) {}
  };

  const getQueryDay = () => {
    const u = new URL(location.href);
    const v = u.searchParams.get("day");
    const n = v == null ? null : Number(v);
    return Number.isFinite(n) ? n : null;
  };

  const setQueryDay = (day) => {
    const u = new URL(location.href);
    u.searchParams.set("day", String(day));
    history.replaceState({}, "", u);
  };

  const normalizePlan = (raw) => {
    if (Array.isArray(raw?.weeks)) {
      return raw.weeks.flatMap((weekRow, weekIndex) =>
        (weekRow.days || []).map((dayRow, dayIndex) => ({
          day: Number(dayRow.entry ?? weekIndex * 7 + dayIndex + 1),
          week: Number(weekRow.week ?? weekIndex + 1),
          dayInWeek: Number(dayRow.day ?? dayIndex + 1),
          entry: Number(dayRow.entry ?? weekIndex * 7 + dayIndex + 1),
          readings: Array.isArray(dayRow.readings) ? dayRow.readings : [],
          label: `${weekRow.week ?? weekIndex + 1}주 ${dayRow.day ?? dayIndex + 1}일`,
        }))
      );
    }

    return (raw || []).map((row, i) => {
      const day = Number(row.day ?? row.Day ?? (i + 1));
      const date = row.date ?? row.Date ?? row.mmdd ?? row.MMDD ?? "";
      const readings = row.readings ?? row.Readings ?? row.reading ?? row.Reading ?? [];
      let month = row.month;
      let dayOfMonth = row.dayOfMonth;

      if (
        (!month || !dayOfMonth) &&
        typeof date === "string" &&
        /^\d{2}-\d{2}$/.test(date)
      ) {
        const [mm, dd] = date.split("-").map(Number);
        month = mm;
        dayOfMonth = dd;
      }

      return {
        ...row,
        day,
        date,
        month,
        dayOfMonth,
        readings,
        week: Number(row.week ?? Math.floor(i / 7) + 1),
        dayInWeek: Number(row.dayInWeek ?? ((i % 7) + 1)),
        entry: Number(row.entry ?? day),
        label: row.label ?? `${Number(row.week ?? Math.floor(i / 7) + 1)}주 ${Number(row.dayInWeek ?? ((i % 7) + 1))}일`,
      };
    });
  };

  const renderFatal = (msg, extra = "") => {
    qs("#main-card").html(`
      <div class="bg-white dark:bg-gray-800 rounded-2xl shadow p-5 border border-gray-100 dark:border-gray-700">
        <div class="text-red-600 font-extrabold">데이터 로딩 오류</div>
        <div class="mt-2 text-gray-800 dark:text-gray-100 font-semibold">${escapeHTML(
          msg
        )}</div>
        ${
          extra
            ? `<div class="mt-3 text-sm text-gray-500 dark:text-gray-300">${escapeHTML(
                extra
              )}</div>`
            : ""
        }
      </div>
    `);
  };

  const findNextUndoneDay = (p, cycle, fromDay, days) => {
    const completed = p.cycles[String(cycle)]?.completed || {};
    for (let d = fromDay + 1; d <= days; d++) if (!completed[String(d)]) return d;
    for (let d = 1; d <= days; d++) if (!completed[String(d)]) return d;
    return clamp(fromDay + 1, 1, days);
  };

  const isCycleFinished = (p, cycle, days) => {
    ensureCycle(p, cycle);
    const doneCount = countDone(p.cycles[String(cycle)]?.completed);
    return doneCount >= days;
  };

  const advanceCycleIfFinished = (p, cycle, days) => {
    ensureCycle(p, cycle);
    const k = String(cycle);

    const doneCount = countDone(p.cycles[k]?.completed);
    if (doneCount >= days && !p.cycles[k].finishedAt) p.cycles[k].finishedAt = nowIso();
    if (doneCount < days) p.cycles[k].finishedAt = null;

    if (doneCount < days) return cycle;

    const next = Number(p.activeCycle || cycle) + 1;
    p.activeCycle = next;
    ensureCycle(p, next);
    saveProgress(p);
    return next;
  };

  // =========================================================
  // 7) UI Render (Main / Header / Progress / Nav)
  // =========================================================
  const renderMainCard = (state) => {
    const { PLAN, selectedDay, cycle, days } = state;

    const entry = PLAN[selectedDay - 1];
    const p = loadProgress();
    ensureCycle(p, cycle);
    const done = !!p.cycles[String(cycle)].completed[String(selectedDay)];

    const readings = entry?.readings ?? [];
    const hasReadings = Array.isArray(readings) && readings.length > 0;

    qs("#main-card").html(`
      <div class="bg-white dark:bg-gray-800 rounded-2xl shadow p-5 border border-gray-100 dark:border-gray-700">
        <div class="inline-flex items-center gap-2">
          <span class="text-xs px-2 py-1 rounded-full bg-blue-50 text-blue-700 dark:bg-blue-900/40 dark:text-blue-100">
            ${cycle}독
          </span>
          <span class="text-xs text-gray-500 dark:text-gray-300">
            ${escapeHTML(entry?.label || `${entry?.week || 1}주 ${entry?.dayInWeek || 1}일`)}
          </span>
        </div>

        <div class="mt-2 text-xs text-gray-500 dark:text-gray-300">
          42주 읽기표 중 ${selectedDay}번째 분량
        </div>

        <div class="mt-3 text-[17px] leading-relaxed break-words text-gray-900 dark:text-gray-100 flex flex-wrap gap-2 gap-y-4">
          ${
            hasReadings
              ? renderReadingsHTML(readings)
              : `<span class="text-gray-500 dark:text-gray-300">(데이터 준비중)</span>`
          }
        </div>

        <button id="done-btn"
          class="mt-4 w-full py-3 rounded-xl text-white font-semibold shadow-sm active:scale-[0.99]
          ${done ? "bg-green-600" : "bg-blue-600"}">
          ${done ? "완료됨 ✓ (다시 누르면 해제)" : "읽었어요 :)"}
        </button>
      </div>
    `);

    qs("#done-btn")
      .off("click")
      .on("click", () => {
        const p2 = loadProgress();
        ensureCycle(p2, cycle);

        const wasDone = !!p2.cycles[String(cycle)].completed[String(selectedDay)];
        const nowDone = !wasDone;

        p2.cycles[String(cycle)].completed[String(selectedDay)] = nowDone;

        if (p2.cycles[String(cycle)].startedAt === null)
          p2.cycles[String(cycle)].startedAt = nowIso();

        const doneCount = countDone(p2.cycles[String(cycle)].completed);
        if (doneCount >= days) p2.cycles[String(cycle)].finishedAt = nowIso();
        else p2.cycles[String(cycle)].finishedAt = null;

        saveProgress(p2);

        // 7독 단위 축하
        if (nowDone && doneCount % 7 === 0) fxSmall();

        // 완독 시
        if (nowDone && doneCount >= days) {
          fxBig();

          const nextCycle = advanceCycleIfFinished(p2, cycle, days);
          state.cycle = nextCycle;

          const p3 = loadProgress();
          ensureCycle(p3, state.cycle);

          const nextDay = state.getDefaultDay();
          state.setSelectedDay(nextDay);
          return;
        }

        // 옵션: 완료 후 다음 미완료로 자동 진행
        if (nowDone) {
          state.setSelectedDay(findNextUndoneDay(p2, cycle, selectedDay, days)); // ✅ 변경: selectedDay 기준
          return;
        }

        render(state);
      });
  };

  const renderProgress = (state) => {
    const $p = qs("#progress");
    if (!$p.length) return;

    const p = loadProgress();
    ensureCycle(p, state.cycle);
    const doneMap = p.cycles[String(state.cycle)]?.completed || {};
    const doneCount = countDone(doneMap);
    const pct = Math.floor((doneCount / state.days) * 100);
    $p.text(`진행률: ${state.cycle}독 · ${doneCount}/${state.days} (${pct}%)`);
  };

  const renderHeader = (state) => {
    // share 버튼이 있을 때만
    const $share = qs("#share-btn");
    if ($share.length) {
      $share.off("click").on("click", async () => {
        const url = new URL(location.href);
        url.searchParams.set("day", String(state.selectedDay));
        const shareData = {
          title: "제자훈련 신앙생활 · 42주 성경 1독",
          text: "읽기 분량을 함께 확인해요",
          url: url.toString(),
        };
        try {
          if (navigator.share) await navigator.share(shareData);
          else {
            await navigator.clipboard.writeText(url.toString());
            alert("링크를 복사했어요!");
          }
        } catch {}
      });
    }

    // 홈 버튼이 있을 때만
    const $home = qs("#go-home");
    if ($home.length) {
      $home.off("click").on("click", () => {
        closeBibleModal();
        location.assign("/");
      });
    }
  };

  const updateNavButtons = (state) => {
    qs("#prev-btn").toggleClass(
      "invisible pointer-events-none",
      state.selectedDay <= DAY_MIN
    );
    qs("#next-btn").toggleClass(
      "invisible pointer-events-none",
      state.selectedDay >= state.days
    );
  };

  const initBottomNav = (state) => {
    qs("#prev-btn")
      .off("click")
      .on("click", () => {
        if (state.selectedDay <= DAY_MIN) return;
        state.setSelectedDay(state.selectedDay - 1);
      });

    qs("#next-btn")
      .off("click")
      .on("click", () => {
        if (state.selectedDay >= state.days) return;
        state.setSelectedDay(state.selectedDay + 1);
      });

    qs("#today-btn")
      .off("click")
      .on("click", () => state.setSelectedDay(state.getDefaultDay()));
  };

  // 옵션 UI가 있는 경우에만 연결(없으면 무시)
  const initOptions = () => {
    const opt = loadOptions();

    const $wake = qs("#opt-keep-screen-awake");
    if ($wake.length) {
      $wake.prop("checked", !!opt.keepScreenAwake);
      applyWakeLockOption(opt.keepScreenAwake);
      $wake.off("change").on("change", async (e) => {
        const next = {
          ...loadOptions(),
          keepScreenAwake: !!e.target.checked,
        };
        saveOptions(next);
        await applyWakeLockOption(next.keepScreenAwake);
      });
      return;
    }

    applyWakeLockOption(opt.keepScreenAwake);
  };

  // =========================================================
  // 8) Events (Modal Close / GOODTV Toggle / Reading Ref)
  // =========================================================
  const bindBibleModalEvents = (state) => {
    // 닫기 클릭
    $(document)
      .off("click.bibleClose")
      .on("click.bibleClose", "[data-bible-close]", () => closeBibleModal());

    // ESC
    $(document)
      .off("keydown.bibleEsc")
      .on("keydown.bibleEsc", (ev) => {
        if (ev.key === "Escape") closeBibleModal();
      });

    // ref 클릭 -> 성경 모달 오픈
    $(document)
      .off("click.bibleRef")
      .on("click.bibleRef", ".reading-ref", async (e) => {
        const ref = $(e.currentTarget).data("ref");
        if (!ref) return;
        await openBibleModal(ref, state);
      });

    // GOODTV 토글(모달 내 버튼)
    $(document)
      .off("click.openBibleAudio")
      .on("click.openBibleAudio", "#open-bible-audio", async () => {
        await toggleGoodtvPanel();
      });

    // ✅ 선택한 Day 분량 이어듣기 버튼 바인딩
  };

  // =========================================================
  // 9) Main Render
  // =========================================================
  const render = (state) => {
    renderHeader(state);
    renderMainCard(state);
    updateNavButtons(state);
    renderProgress(state);
  };

  // =========================================================
  // 10) Boot
  // =========================================================
  (async () => {
    try {
      const RAW = await fetch("./data.json", { cache: "no-cache" }).then((r) =>
        r.json()
      );
      const PLAN = normalizePlan(RAW);

      if (!Array.isArray(PLAN) || PLAN.length === 0) {
        renderFatal(
          "data.json이 비어있거나 형식이 올바르지 않아요.",
          "bible-read/data.json 내용을 확인해 주세요."
        );
        return;
      }

      const days = PLAN.length;

      const p = loadProgress();
      ensureCycle(p, p.activeCycle);

      // 이미 완독 상태면 자동 다음 독
      if (isCycleFinished(p, p.activeCycle, days)) {
        p.activeCycle = advanceCycleIfFinished(p, p.activeCycle, days);
      } else {
        saveProgress(p);
      }

      initOptions();

      const queryDay = getQueryDay();
      // 초기 day 선택: 쿼리가 없으면 첫 미완료 분량
      let initialDay;
      if (queryDay != null) {
        initialDay = clamp(queryDay, DAY_MIN, days);
      } else {
        const p2 = loadProgress();
        const cycle = Number(p2.activeCycle || 1);
        ensureCycle(p2, cycle);
        initialDay = findNextUndoneDay(p2, cycle, 0, days);
      }

      const pFinal = loadProgress();
      const state = {
        PLAN,
        days,
        selectedDay: initialDay,
        cycle: Number(pFinal.activeCycle || 1),
        getDefaultDay: () => {
          const progress = loadProgress();
          ensureCycle(progress, state.cycle);
          return findNextUndoneDay(progress, state.cycle, 0, state.days);
        },
        setSelectedDay: (d) => {
          state.selectedDay = clamp(d, DAY_MIN, days);
          setQueryDay(state.selectedDay);
          resetGoodtvStateKeepPanel(); // ✅ Day 변경 시 "패널 유지 + 상태 초기화"
          render(state);
        },
      };

      initBottomNav(state);
      render(state);

      bindBibleModalEvents(state);
      bindGoodtvControls(state);
    } catch (e) {
      renderFatal("예상치 못한 오류", String(e?.message || e));
      console.error(e);
    }
  })();
})();
