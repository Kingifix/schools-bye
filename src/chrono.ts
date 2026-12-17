import { manualMarks } from "./final";
import { goToday, jumpToDay } from "./schedule";
import { closeSheet, openSheet } from "./sheet";
import { getWeekData, loadQuarterWeeks, quarters, setView } from "./state";
import type { Quarter, ScheduleResponse } from "./types";
import { $, escapeHtml, handleError, isSame, isoOfDay, levelOfMark, markLevel, setBusy, shortSubject, weekRange } from "./utils";

interface ChronoEntry {
  q: string | null;
  w: string;
  dom: number;
  subject: string;
  value: string;
  level: string;
  manual: boolean;
}

interface ChronoDayBlock {
  label: string;
  entries: ChronoEntry[];
}

interface ChronoWeekBlock {
  wid: string;
  days: ChronoDayBlock[];
}

const loadedWeeks: ChronoWeekBlock[] = [];
const chronoItems: ChronoEntry[] = [];
let filterSubject: string | null = null; // null = all

let chronoFirst = true;
let chronoNextWeek: { q: string; w: string } | null = null;
let chronoQuartersLeft: Quarter[] = [];
let chronoDone = false;
let chronoLoading = false;
let chronoFailed = false;
let chronoIO: IntersectionObserver | null = null;

export function resetChrono() {
  loadedWeeks.length = 0;
  chronoItems.length = 0;
  filterSubject = null;
  chronoFirst = true;
  chronoNextWeek = null;
  chronoQuartersLeft = [];
  chronoDone = false;
  chronoLoading = false;
  chronoFailed = false;
  $("chrono-list").innerHTML = "";
  $("chrono-filter-label").textContent = "Все предметы";
  $("chrono-status").textContent = "";
}

function extractWeekBlock(res: ScheduleResponse): ChronoWeekBlock | null {
  const wid = res.week_id;
  if (!wid) return null;
  const days: ChronoDayBlock[] = [];
  for (let di = res.days.length - 1; di >= 0; di--) {
    const day = res.days[di];
    const iso = isoOfDay(day, di, wid);
    const dom = Number(day.date.match(/\d{1,2}/)?.[0] ?? iso?.slice(8, 10));
    const entries: ChronoEntry[] = [];
    for (const l of [...day.lessons].reverse()) {
      if (l.mark) {
        entries.push({ q: res.quarter_id, w: wid, dom, subject: l.subject, value: l.mark, level: levelOfMark(l.mark), manual: false });
      }
    }
    for (const m of manualMarks.filter((x) => x.iso === iso)) {
      entries.push({ q: res.quarter_id, w: wid, dom, subject: m.subject, value: String(m.value), level: markLevel(m.value), manual: true });
    }
    if (entries.length) {
      days.push({ label: day.date ? `${day.date}, ${day.day_of_week}` : day.day_of_week, entries });
    }
  }
  return days.length ? { wid, days } : null;
}

function collectSubjects(): string[] {
  const seen: string[] = [];
  for (const w of loadedWeeks) {
    for (const d of w.days) {
      for (const e of d.entries) {
        if (!seen.some((s) => isSame(s, e.subject))) seen.push(e.subject);
      }
    }
  }
  return seen.sort((a, b) => shortSubject(a).localeCompare(shortSubject(b), "ru"));
}

function updateFilterLabel() {
  $("chrono-filter-label").textContent = filterSubject ? shortSubject(filterSubject) : "Все предметы";
}

function openFilterMenu() {
  const subjects = collectSubjects();
  const rows = [
    `<div class="sheet-item${filterSubject === null ? " picked" : ""}" data-url=""><span>Все предметы</span>${filterSubject === null ? "<span>✓</span>" : ""}</div>`,
    ...subjects.map((s) => {
      const picked = filterSubject !== null && isSame(filterSubject, s);
      return `<div class="sheet-item${picked ? " picked" : ""}" data-url="${escapeHtml(s)}"><span>${escapeHtml(shortSubject(s))}</span>${picked ? "<span>✓</span>" : ""}</div>`;
    }),
  ];
  openSheet(
    `<div class="sheet-title">Предмет</div><div class="pick-list">${rows.join("")}</div>`,
    (el) => {
      filterSubject = el.dataset.url || null;
      closeSheet();
      updateFilterLabel();
      renderChronoList();
    },
  );
}

function renderChronoList() {
  chronoItems.length = 0;
  let html = "";
  for (const w of loadedWeeks) {
    let weekHtml = "";
    for (const d of w.days) {
      const matching = filterSubject ? d.entries.filter((e) => isSame(e.subject, filterSubject!)) : d.entries;
      if (!matching.length) continue;
      const rows = matching
        .map((e) => {
          const k = chronoItems.push(e) - 1;
          return `<div class="chrono-mark" data-i="${k}"><div class="new-mark-info"><div class="new-mark-subj">${escapeHtml(
            shortSubject(e.subject),
          )}</div></div><div class="lesson-mark ${e.level}${e.manual ? " manual" : ""}">${escapeHtml(e.value)}</div></div>`;
        })
        .join("");
      weekHtml += `<div class="chrono-day">${escapeHtml(d.label)}</div>${rows}`;
    }
    if (weekHtml) html += `<div class="chrono-week">Неделя ${weekRange(w.wid)}</div>${weekHtml}`;
  }
  $("chrono-list").innerHTML = html;
  if (chronoDone) {
    $("chrono-status").textContent = chronoItems.length ? "Это все отметки" : "Отметок пока нет";
  }
}

async function chronoMore() {
  if (chronoLoading || chronoDone) return;
  chronoLoading = true;
  chronoFailed = false;
  setBusy(true);
  $("chrono-status").textContent = "Загружаю…";
  try {
    let added = false;
    while (!added && !chronoDone) {
      if (chronoFirst) {
        const res = await getWeekData(null, null);
        chronoFirst = false;
        const qi = quarters.findIndex((q) => q.id === res.quarter_id);
        chronoQuartersLeft = qi > 0 ? quarters.slice(0, qi).reverse() : [];
        chronoNextWeek = res.prev_week_id && res.quarter_id ? { q: res.quarter_id, w: res.prev_week_id } : null;
        const blk = extractWeekBlock(res);
        if (blk) {
          loadedWeeks.push(blk);
          added = true;
        }
      } else if (chronoNextWeek) {
        const { q, w } = chronoNextWeek;
        const res = await getWeekData(q, w);
        chronoNextWeek = res.prev_week_id ? { q, w: res.prev_week_id } : null;
        const blk = extractWeekBlock(res);
        if (blk) {
          loadedWeeks.push(blk);
          added = true;
        }
      } else if (chronoQuartersLeft.length) {
        const weeks = await loadQuarterWeeks(chronoQuartersLeft.shift()!.id);
        for (const w of [...weeks].reverse()) {
          const blk = extractWeekBlock(w);
          if (blk) {
            loadedWeeks.push(blk);
            added = true;
          }
        }
      } else {
        chronoDone = true;
      }
    }
    updateFilterLabel();
    renderChronoList();
    if (!chronoDone) $("chrono-status").textContent = "";
  } catch (e) {
    chronoFailed = true;
    handleError(e);
    $("chrono-status").textContent = "Не загрузилось — нажми, чтобы повторить";
  } finally {
    chronoLoading = false;
    setBusy(false);
  }
}

function armChrono() {
  const sentinel = $("chrono-sentinel");
  if (!chronoIO) {
    chronoIO = new IntersectionObserver(
      (entries) => {
        if (!entries.some((e) => e.isIntersecting)) return;
        chronoMore().then(() => {
          if (!chronoDone && !chronoFailed) {
            chronoIO!.unobserve(sentinel);
            chronoIO!.observe(sentinel);
          }
        });
      },
      { rootMargin: "800px" },
    );
    chronoIO.observe(sentinel);
  }
}

export function showChrono() {
  setView({ kind: "chrono" });
  updateFilterLabel();
  renderChronoList();
  armChrono();
}

export function initChrono() {
  $("chrono-back").addEventListener("click", goToday);
  $("chrono-filter-btn").addEventListener("click", openFilterMenu);
  $("chrono-status").addEventListener("click", () => {
    if (chronoFailed) chronoMore();
  });
  $("chrono-list").addEventListener("click", (e) => {
    const row = (e.target as HTMLElement).closest<HTMLElement>(".chrono-mark");
    const it = row && chronoItems[Number(row.dataset.i)];
    if (it) jumpToDay(it.q, it.w, it.dom, it.subject, it.value);
  });
}
