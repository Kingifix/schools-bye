import { invoke } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import fileIcon from "./assets/icons/file-attachment.svg";
import { closeSheet, isSheetOpen, onLongPress, openSheet, setSheetLongPress } from "./sheet";
import {
  cacheKey,
  currentIsLanding,
  currentQuarterId,
  currentWeekId,
  isMenuOpen,
  loadQuarters,
  quarters,
  setCurrentLocation,
  setView,
  syncChapterFromQuarter,
  view,
  weekCache,
} from "./state";
import { DETAILS_TTL, saveDetailsCache, saveOfflineWeek, store } from "./store";
import type { Attachment, Day, DetailSection, DetailsResponse, Lesson, LessonDetails, ManualMark, NewMark, ScheduleResponse } from "./types";
import {
  $,
  escapeHtml,
  handleError,
  haptic,
  isSame,
  isoAddDays,
  isoOfDay,
  levelOfMark,
  linkify,
  mondayOf,
  parseRuDate,
  sameSubject,
  setBusy,
  shortSubject,
  toast,
  todayIso,
  weekRange,
} from "./utils";

let requestSeq = 0;
export let shownDays: Day[] | null = null;
export let shownWeekId: string | null = null;
let shownNextWeekId: string | null = null;
let shownPrevWeekId: string | null = null;
let shownQuarterId: string | null = null;

// Callbacks wired from main/final to avoid circular imports
let getManualMarks: () => ManualMark[] = () => [];
let onMarksChanged: () => void = () => {};

export function bindScheduleCallbacks(opts: {
  getManualMarks: () => ManualMark[];
  onMarksChanged: () => void;
}) {
  getManualMarks = opts.getManualMarks;
  onMarksChanged = opts.onMarksChanged;
}

// ---------- preferences ----------

export let autoscroll = store.get<boolean>("autoscroll") ?? true;
export function setAutoscroll(v: boolean) {
  autoscroll = v;
  store.set("autoscroll", v);
}

export let swipesEnabled = store.get<boolean>("swipes") ?? true;
export function setSwipesEnabled(v: boolean) {
  swipesEnabled = v;
  store.set("swipes", v);
}

// ---------- lesson details (REST API) ----------

const details = new Map<string, Promise<DetailsResponse | null>>();
const detailsReady = new Map<string, DetailsResponse>();
let apiTokenMissing = false;

export function clearDetailsCacheMemory() {
  details.clear();
  detailsReady.clear();
  apiTokenMissing = false;
}

export function loadDetails(weekId: string | null, force = false): Promise<DetailsResponse | null> {
  const key = weekId ?? "landing";
  const existing = details.get(key);
  if (existing && !force) return existing;
  if (!force && weekId) {
    const cached = store.get<{ at: number; data: DetailsResponse }>(`details:${weekId}`);
    if (cached && Date.now() - cached.at < DETAILS_TTL) {
      detailsReady.set(key, cached.data);
      detailsReady.set(cached.data.monday, cached.data);
      const p = Promise.resolve(cached.data);
      details.set(key, p);
      return p;
    }
  }
  const p = invoke<DetailsResponse>("fetch_lesson_details", { weekId })
    .then((r) => {
      apiTokenMissing = false;
      details.set(r.monday, p);
      detailsReady.set(key, r);
      detailsReady.set(r.monday, r);
      if (weekId) saveDetailsCache(weekId, r);
      return r;
    })
    .catch((e) => {
      if (String(e).includes("NO_API_TOKEN")) apiTokenMissing = true;
      else console.error("details", e);
      if (details.get(key) === p) details.delete(key);
      return null;
    });
  details.set(key, p);
  return p;
}

async function currentDetails(): Promise<DetailsResponse | null> {
  if (currentIsLanding && details.has("landing")) {
    const d = await details.get("landing")!;
    if (d && (!currentWeekId || d.monday === currentWeekId)) return d;
  }
  if (currentWeekId) return loadDetails(currentWeekId);
  return loadDetails(null);
}

export function findLessonDetails(det: DetailsResponse, dayIndex: number, day: Day, lesson: Lesson): LessonDetails | null {
  const dom = Number(day.date.match(/\d{1,2}/)?.[0] ?? NaN);
  const byDate =
    det.days.find((d) => Number(d.date.slice(8, 10)) === dom) ??
    det.days.find((d) => d.date === isoAddDays(det.monday, dayIndex));
  if (!byDate) return null;
  const sameSubj = (l: LessonDetails) => !!l.subject && l.subject.toLowerCase() === lesson.subject.toLowerCase();
  return (
    byDate.lessons.find((l) => Number(l.number) === lesson.number && (!l.subject || sameSubj(l))) ??
    byDate.lessons.find((l) => Number(l.number) === lesson.number) ??
    byDate.lessons.find(sameSubj) ??
    null
  );
}

function fmtTime(s: string | null): string {
  if (!s) return "";
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}))?/);
  if (!m) return s;
  return `${m[3]}.${m[2]}.${m[1]}${m[4] ? ` ${m[4]}:${m[5]}` : ""}`;
}

const SECTION_LABELS: Record<string, string> = {
  theme: "Тема урока",
  note: "Заметка учителя",
  hometask: "Домашнее задание",
  remark: "Замечание",
  remarks: "Замечание",
  comment: "Комментарий",
  notice: "Примечание",
  mark: "Отметка",
};

function sectionHtml(s: DetailSection): string {
  const label = SECTION_LABELS[s.key] ?? s.key;
  const isMark = s.key === "mark";
  const times = [
    s.created ? `${isMark ? "выставлена" : "создано"} ${fmtTime(s.created)}` : "",
    s.updated && s.updated !== s.created ? `${isMark ? "изменена" : "изменено"} ${fmtTime(s.updated)}` : "",
  ]
    .filter(Boolean)
    .join(" · ");
  return `<div class="det-section">
    <div class="det-label">${escapeHtml(label)}${s.kind ? ` <span class="det-kind">${escapeHtml(s.kind)}</span>` : ""}</div>
    ${s.text ? `<div class="det-text">${linkify(s.text)}</div>` : ""}
    ${times ? `<div class="det-time">${times}</div>` : ""}
  </div>`;
}

export function noteLabel(note: DetailSection): string {
  const short = note.text.length <= 40 ? note.text : "";
  return [note.kind, short].filter(Boolean).join(" · ") || "заметка";
}

async function showLessonDetails(day: Day, dayIndex: number, lesson: Lesson) {
  const title = lesson.number ? `${lesson.number}. ${shortSubject(lesson.subject)}` : shortSubject(lesson.subject);
  const head =
    `<div class="det-head"><div>` +
    `<p class="sheet-sub det-date">${escapeHtml(day.date ? `${day.date}, ${day.day_of_week}` : day.day_of_week)}</p>` +
    `<div class="sheet-title">${escapeHtml(title)}</div><div id="det-note"></div></div>` +
    (lesson.mark ? `<div class="lesson-mark ${levelOfMark(lesson.mark)}">${escapeHtml(lesson.mark)}</div>` : "") +
    `</div>`;
  const hwFallback = lesson.homework
    ? sectionHtml({ key: "hometask", kind: null, text: lesson.homework, created: null, updated: null })
    : "";
  openSheet(`${head}<div id="det-body"><p class="sheet-sub det-loading">Загружаю подробности…</p></div>`, undefined);

  const det = await currentDetails();
  const body = document.getElementById("det-body");
  if (!body || !isSheetOpen()) return;
  const info = det ? findLessonDetails(det, dayIndex, day, lesson) : null;
  let html = "";
  const note = info?.sections.find((s) => s.key === "note");
  const noteBox = document.getElementById("det-note");
  if (note && noteBox) noteBox.innerHTML = `<span class="det-note-chip">${escapeHtml(noteLabel(note))}</span>`;
  const noteInChip = !!note && note.text.length <= 40 && !note.created && !note.updated;
  if (info && info.sections.length) {
    const sections = info.sections.filter((s) => !(noteInChip && s === note));
    if (!sections.some((s) => s.key === "hometask") && hwFallback) html += hwFallback;
    html = sections.map(sectionHtml).join("") + html;
  } else {
    html = hwFallback;
    if (!det) {
      html += `<p class="sheet-sub">${
        apiTokenMissing
          ? "Чтобы видеть темы уроков и заметки, выйди и войди заново (свои отметки сохранятся)."
          : "Не удалось загрузить тему урока и заметки."
      }</p>`;
    } else {
      html += `<p class="sheet-sub">Учитель не добавил тему или заметку.</p>`;
    }
  }
  body.innerHTML = html;
}

function readyDetails(): DetailsResponse | null {
  if (currentIsLanding) {
    const d = detailsReady.get("landing");
    if (d && (!currentWeekId || d.monday === currentWeekId)) return d;
  }
  return currentWeekId ? (detailsReady.get(currentWeekId) ?? null) : null;
}

const hhmm = (t: string) => t.replace(/^0/, "");
const toMin = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));

function applyTime(row: HTMLElement, info: LessonDetails) {
  if (!info.time_start || row.querySelector(".lesson-time")) return;
  const span = document.createElement("span");
  span.className = "lesson-time";
  span.textContent = info.time_end ? `${hhmm(info.time_start)}–${hhmm(info.time_end)}` : hhmm(info.time_start);
  row.querySelector(".lesson-subject")?.appendChild(span);
  if (info.time_end) row.dataset.end = String(toMin(info.time_end));
}

function applyNotes(det: DetailsResponse) {
  document.querySelectorAll<HTMLElement>(".lesson[data-day]").forEach((row) => {
    const entry = rowLessons.get(row);
    if (!entry) return;
    const info = findLessonDetails(det, entry.dayIndex, entry.day, entry.lesson);
    if (info) applyTime(row, info);
    if (row.querySelector(".note-badge")) return;
    const note = info?.sections.find((s) => s.key === "note");
    if (!note) return;
    const badge = document.createElement("span");
    badge.className = "note-badge";
    badge.textContent = noteLabel(note);
    row.querySelector(".lesson-subject")?.after(badge);
  });
}

async function markLessonsWithNotes() {
  const det = await currentDetails();
  if (det) applyNotes(det);
  if (det) alignSchedule();
}

const rowLessons = new WeakMap<HTMLElement, { day: Day; dayIndex: number; lesson: Lesson }>();

// ---------- week pill (date range flash + "Сегодня" button) ----------

let pillFlashTimer = 0;
let pillFlashing = false;

const TODAY_SVG = `<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12a9 9 0 1 0 3-6.7"/><path d="M3 4v4.5h4.5"/></svg>`;

function updateWeekPill(flashMonday?: string) {
  const pill = $("week-pill");
  if (!pill) return;
  const thisMonday = mondayOf(todayIso());
  const awayFromToday = !!shownWeekId && shownWeekId !== thisMonday;

  if (flashMonday && /^\d{4}-\d{2}-\d{2}$/.test(flashMonday)) {
    pillFlashing = true;
    pill.innerHTML = `<span>${weekRange(flashMonday)}</span>`;
    pill.classList.add("show");
    pill.classList.remove("today-mode");
    clearTimeout(pillFlashTimer);
    pillFlashTimer = window.setTimeout(() => {
      pillFlashing = false;
      updateWeekPill();
    }, 1500);
    return;
  }

  if (pillFlashing) return;

  if (awayFromToday) {
    pill.innerHTML = `${TODAY_SVG}<span>Сегодня</span>`;
    pill.classList.add("show", "today-mode");
  } else {
    pill.classList.remove("show", "today-mode");
  }
}

export function goToday() {
  const curQ = quarters.findIndex((q) => q.is_current);
  setView({ kind: "chapter", index: curQ >= 0 ? curQ : -1 });
  fetchWeek(null, null, { scrollToToday: true });
}

// ---------- new marks ----------

let newMarks: NewMark[] = [];
let lastMarksCheck = 0;

export function resetNewMarksState() {
  newMarks = [];
  lastMarksCheck = 0;
  $("marks-btn").classList.remove("show");
}

export async function checkNewMarks(force = false) {
  const storedAt = store.get<number>("marks-check") ?? 0;
  if (!force && Date.now() - Math.max(lastMarksCheck, storedAt) < 60_000) return;
  lastMarksCheck = Date.now();
  store.set("marks-check", lastMarksCheck);
  try {
    newMarks = await invoke<NewMark[]>("fetch_new_marks");
  } catch (e) {
    if (String(e).includes("SESSION_EXPIRED")) throw e;
    console.error("new marks", e);
    return;
  }
  $("marks-btn").classList.toggle("show", newMarks.length > 0);
  if (newMarks.length > 0) {
    const sig = JSON.stringify(newMarks.map((m) => [m.date, m.subject, m.value]));
    if (sig !== store.get<string>("marks-sig")) {
      store.set("marks-sig", sig);
      onMarksChanged();
      const weekIds = Array.from(
        new Set(
          newMarks
            .map((m) => parseRuDate(m.date))
            .filter((iso): iso is string => Boolean(iso))
            .map(mondayOf),
        ),
      );
      if (weekIds.length > 0) {
        invoke("invalidate_weeks", { weekIds }).catch(() => {});
      }
      if (
        view.kind === "chapter" &&
        currentQuarterId &&
        currentWeekId &&
        (currentIsLanding || weekIds.includes(currentWeekId))
      ) {
        void fetchWeek(currentQuarterId, currentIsLanding ? null : currentWeekId, { keepScroll: true, force: true });
      }
    }
  }
}

// ---------- focus / jump ----------

let pendingFocus: { dom: number; subject: string; value: string } | null = null;

function focusDay(f: typeof pendingFocus) {
  if (!f) return;
  const header = document.querySelector<HTMLElement>(`.day-header[data-dom="${f.dom}"]`);
  if (!header) return;
  const headerH = $("app-header").offsetHeight;
  window.scrollTo({ top: header.getBoundingClientRect().top + window.scrollY - headerH, behavior: "instant" });
  let el = header.nextElementSibling as HTMLElement | null;
  const rows: HTMLElement[] = [];
  while (el && el.classList.contains("lesson")) {
    rows.push(el);
    el = el.nextElementSibling as HTMLElement | null;
  }
  const matches = rows.filter((r) => {
    const l = rowLessons.get(r)?.lesson;
    return !!l && (l.subject === f.subject || sameSubject(l.subject, f.subject));
  });
  const best = matches.find((r) => rowLessons.get(r)?.lesson.mark?.includes(f.value)) ?? matches[0];
  if (best) {
    best.classList.remove("flash");
    void best.offsetWidth;
    best.classList.add("flash");
  }
}

export function jumpToDay(quarterId: string | null, weekId: string, dom: number, subject: string, value: string) {
  pendingFocus = { dom, subject, value };
  const qi = quarters.findIndex((q) => q.id === quarterId);
  setView({ kind: "chapter", index: qi >= 0 ? qi : view.kind === "chapter" ? view.index : -1 });
  if (weekId === currentWeekId) {
    focusDay(pendingFocus);
    pendingFocus = null;
    return;
  }
  fetchWeek(quarterId, weekId);
}

function goToMark(m: NewMark) {
  const iso = parseRuDate(m.date);
  if (!iso) return toast("Не понял дату отметки");
  const quarterId = quarters.find((q) => q.is_current)?.id ?? currentQuarterId;
  jumpToDay(quarterId, mondayOf(iso), Number(iso.slice(8, 10)), m.subject, m.value);
}

// ---------- auto-scroll ----------

let autoPending = false;
for (const ev of ["touchstart", "pointerdown", "wheel", "keydown"]) {
  document.addEventListener(ev, () => (autoPending = false), { capture: true, passive: true });
}

interface DayEls {
  day: Day;
  dayIndex: number;
  header: HTMLElement;
  rows: HTMLElement[];
}
let dayEls: DayEls[] = [];

function lessonEnd(row: HTMLElement): number {
  const e = Number(row.dataset.end);
  if (e) return e;
  const n = rowLessons.get(row)?.lesson.number ?? 1;
  return 510 + (n - 1) * 55 + 45;
}

function alignSchedule() {
  if (!autoPending || view.kind !== "chapter" || !dayEls.length) return;
  const headerH = $("app-header").offsetHeight;
  const goTo = (el: HTMLElement | null) =>
    window.scrollTo({ top: el ? el.getBoundingClientRect().top + window.scrollY - headerH : 0, behavior: "instant" });
  const today = todayIso();
  const now = new Date();
  const nowMin = now.getHours() * 60 + now.getMinutes();
  const isos = dayEls.map((d) => isoOfDay(d.day, d.dayIndex, shownWeekId));

  let target: HTMLElement | null = null;
  const idx = isos.indexOf(today);
  if (idx >= 0) {
    const d = dayEls[idx];
    const next = d.rows.find((r) => lessonEnd(r) > nowMin);
    target = next ? (next === d.rows[0] ? d.header : next) : (dayEls[idx + 1]?.header ?? null);
  } else {
    const fut = isos.findIndex((i) => i !== null && i > today);
    if (fut >= 0) target = dayEls[fut].header;
  }
  const isCurrentWeek = !!shownWeekId && mondayOf(today) === shownWeekId;
  if (!target && isCurrentWeek && shownNextWeekId) {
    updateWeekPill(shownNextWeekId);
    fetchWeek(currentQuarterId, shownNextWeekId, { scrollToToday: true });
    return;
  }
  goTo(target);
}

// ---------- rendering ----------

function isToday(day: Day): boolean {
  const now = new Date();
  const m = day.date.match(/(\d{1,2})\.(\d{1,2})/);
  if (m) return Number(m[1]) === now.getDate() && Number(m[2]) === now.getMonth() + 1;
  const wd = now.toLocaleDateString("ru-RU", { weekday: "long" }).toLowerCase();
  return currentIsLanding && day.day_of_week.toLowerCase() === wd;
}

let opening = false;
async function openFile(f: Attachment, share = false) {
  if (opening) return;
  opening = true;
  toast(share ? `Готовлю «${f.name}»…` : `Открываю «${f.name}»…`);
  try {
    await invoke("open_attachment", { url: f.download_url, name: f.name, share });
  } catch (e) {
    handleError(e);
  } finally {
    opening = false;
  }
}

async function showAttachments(url: string, share = false) {
  try {
    const files = await invoke<Attachment[]>("fetch_attachments", { url });
    if (files.length === 0) return toast("Файлов нет");
    if (files.length === 1) return openFile(files[0], share);
    openSheet(
      files
        .map(
          (f, i) =>
            `<div class="sheet-item" data-url="${i}">${escapeHtml(f.name)} <span class="file-size">${escapeHtml(f.size ?? "")}</span></div>`,
        )
        .join(""),
      (el) => {
        closeSheet();
        openFile(files[Number(el.dataset.url)]);
      },
    );
    setSheetLongPress((el) => {
      closeSheet();
      openFile(files[Number(el.dataset.url)], true);
    });
  } catch (e) {
    handleError(e);
  }
}

export function renderSchedule(days: Day[], scrollToToday: boolean) {
  shownDays = days;
  dayEls = [];
  const container = $("schedule");
  const frag = document.createDocumentFragment();
  let todayHeader: HTMLElement | null = null;

  if (shownWeekId) {
    const label = document.createElement("div");
    label.className = "week-label";
    label.textContent = `Неделя ${weekRange(shownWeekId)}`;
    frag.appendChild(label);
  }

  for (const [dayIndex, day] of days.entries()) {
    if (day.lessons.length === 0) continue;

    const header = document.createElement("div");
    header.className = "day-header";
    header.textContent = day.date ? `${day.date}, ${day.day_of_week}` : day.day_of_week;
    const dom = day.date.match(/\d{1,2}/)?.[0];
    if (dom) header.dataset.dom = String(Number(dom));
    if (isToday(day)) {
      header.classList.add("today");
      todayHeader = header;
    }
    frag.appendChild(header);
    const els: DayEls = { day, dayIndex, header, rows: [] };
    dayEls.push(els);

    for (const lesson of day.lessons) {
      const row = document.createElement("div");
      els.rows.push(row);
      row.className = "lesson";
      row.dataset.day = String(dayIndex);
      rowLessons.set(row, { day, dayIndex, lesson });
      row.addEventListener("click", (e) => {
        const t = e.target as HTMLElement;
        if (t.closest("a, button")) return;
        if (window.getSelection()?.toString()) return;
        showLessonDetails(day, dayIndex, lesson);
      });

      const body = document.createElement("div");
      body.className = "lesson-body";

      const subject = document.createElement("p");
      subject.className = "lesson-subject";
      subject.textContent = lesson.number ? `${lesson.number}. ${shortSubject(lesson.subject)}` : shortSubject(lesson.subject);

      const hwBox = document.createElement("div");
      hwBox.className = "homework-container";
      const hw = document.createElement("p");
      hw.className = "lesson-homework";
      hw.innerHTML = escapeHtml(lesson.homework ?? "Нет д/з").replace(
        /(https?:\/\/[^\s<]+)/g,
        '<a href="$1" class="hw-link">$1</a>',
      );
      hwBox.appendChild(hw);

      if (lesson.attachments_url) {
        const btn = document.createElement("button");
        btn.className = "attachment-btn";
        btn.innerHTML = `<img src="${fileIcon}" alt="" class="attachment-icon" /><span>Файл</span>`;
        btn.onclick = () => showAttachments(lesson.attachments_url!);
        onLongPress(btn, () => showAttachments(lesson.attachments_url!, true));
        hwBox.appendChild(btn);
      }

      body.append(subject, hwBox);
      row.appendChild(body);

      if (lesson.mark) {
        const mark = document.createElement("div");
        mark.className = `lesson-mark ${levelOfMark(lesson.mark)}`;
        mark.textContent = lesson.mark;
        row.appendChild(mark);
      }
      frag.appendChild(row);
    }
  }

  if (!frag.childNodes.length) {
    const empty = document.createElement("p");
    empty.className = "empty";
    empty.textContent = "На этой неделе уроков нет";
    frag.appendChild(empty);
  }

  container.replaceChildren(frag);
  const det = readyDetails();
  if (det) applyNotes(det);
  container.classList.remove("fade-in");
  void container.offsetWidth;
  container.classList.add("fade-in");

  if (scrollToToday && !autoPending) {
    const headerH = $("app-header").offsetHeight;
    const top = todayHeader ? todayHeader.getBoundingClientRect().top + window.scrollY - headerH : 0;
    window.scrollTo({ top, behavior: "instant" });
  }
}

function goPrevWeek() {
  if (!shownPrevWeekId) return;
  updateWeekPill(shownPrevWeekId);
  fetchWeek(shownQuarterId, shownPrevWeekId);
}

function goNextWeek() {
  if (!shownNextWeekId) return;
  updateWeekPill(shownNextWeekId);
  fetchWeek(shownQuarterId, shownNextWeekId);
}

function applyWeek(res: ScheduleResponse, isLanding: boolean, keepScroll: number | null, scrollToToday: boolean) {
  setCurrentLocation(res.quarter_id, res.week_id, isLanding);
  if (view.kind === "chapter" && view.index < 0) syncChapterFromQuarter();
  shownWeekId = res.week_id ?? (isLanding ? mondayOf(todayIso()) : null);
  shownPrevWeekId = res.prev_week_id;
  shownNextWeekId = res.next_week_id;
  shownQuarterId = res.quarter_id;

  renderSchedule(res.days, keepScroll === null && scrollToToday);
  updateWeekPill();

  const prev = $<HTMLButtonElement>("prev-week");
  const next = $<HTMLButtonElement>("next-week");
  prev.disabled = !res.prev_week_id;
  next.disabled = !res.next_week_id;
  prev.onclick = goPrevWeek;
  next.onclick = goNextWeek;

  if (autoPending) {
    requestAnimationFrame(alignSchedule);
  } else if (keepScroll !== null) {
    requestAnimationFrame(() => window.scrollTo({ top: keepScroll, behavior: "instant" }));
  } else if (!scrollToToday) {
    window.scrollTo({ top: 0, behavior: "instant" });
  }
  if (pendingFocus) {
    const f = pendingFocus;
    requestAnimationFrame(() => focusDay(f));
  }
}

export function openChapter(index: number, quarterId: string) {
  setView({ kind: "chapter", index });
  fetchWeek(quarterId, null, { scrollToToday: true });
}

export async function fetchWeek(
  quarterId: string | null,
  weekId: string | null,
  opts: { keepScroll?: boolean; scrollToToday?: boolean; force?: boolean } = {},
) {
  const seq = ++requestSeq;
  autoPending = autoscroll && !!opts.scrollToToday;
  const key = cacheKey(quarterId, weekId);
  const cached = weekCache.get(key);
  const scrollBefore = window.scrollY;

  if (cached && !opts.force) {
    applyWeek(cached, weekId === null, opts.keepScroll ? scrollBefore : null, !!opts.scrollToToday);
  }

  const landing = weekId === null && quarterId === null;
  loadDetails(landing ? null : weekId, !!opts.force).then(() => {
    if (seq === requestSeq) markLessonsWithNotes();
  });

  setBusy(true);
  try {
    const res = await invoke<ScheduleResponse>("fetch_schedule", { weekId, quarterId });
    if (seq !== requestSeq) return;
    if (!landing && weekId === null && res.week_id && !details.has("landing") && !detailsReady.has(res.week_id)) {
      loadDetails(res.week_id).then(() => {
        if (seq === requestSeq) markLessonsWithNotes();
      });
    }
    weekCache.set(key, res);
    if (res.week_id) weekCache.set(cacheKey(res.quarter_id, res.week_id), res);
    saveOfflineWeek(key, res);
    if (weekId === null && quarterId === null) store.set("last-week", res);

    const changed = !cached || JSON.stringify(cached) !== JSON.stringify(res);
    if (changed || opts.force) {
      const keep = cached || opts.keepScroll ? window.scrollY : null;
      applyWeek(res, weekId === null, keep, !cached && !!opts.scrollToToday);
    }
    if (quarterId === null) loadQuarters();
    markLessonsWithNotes();
    await checkNewMarks(!!opts.force);
  } catch (e) {
    if (seq === requestSeq) handleError(e);
  } finally {
    if (seq === requestSeq) {
      setBusy(false);
      pendingFocus = null;
    }
  }
}

// ---------- horizontal swipes between weeks ----------

function initWeekSwipes() {
  const el = $("schedule");
  let startX = 0;
  let startY = 0;
  let tracking = false;
  let locked: "x" | "y" | null = null;
  let dx = 0;

  const resetTransform = () => {
    el.style.transition = "transform 0.18s ease-out";
    el.style.transform = "";
    window.setTimeout(() => {
      el.style.transition = "";
    }, 190);
  };

  el.addEventListener(
    "touchstart",
    (e) => {
      if (!swipesEnabled || view.kind !== "chapter" || isSheetOpen() || isMenuOpen()) return;
      if (e.touches.length !== 1) return;
      if (window.getSelection()?.toString()) return;
      startX = e.touches[0].clientX;
      if (startX <= 24 || startX >= window.innerWidth - 24) return;
      startY = e.touches[0].clientY;
      tracking = true;
      locked = null;
      dx = 0;
      el.style.transition = "";
    },
    { passive: true },
  );

  el.addEventListener(
    "touchmove",
    (e) => {
      if (!tracking || e.touches.length !== 1) return;
      const curDx = e.touches[0].clientX - startX;
      const curDy = e.touches[0].clientY - startY;
      if (locked === null) {
        if (Math.abs(curDx) < 12 && Math.abs(curDy) < 12) return;
        locked = Math.abs(curDx) > Math.abs(curDy) * 1.8 ? "x" : "y";
      }
      if (locked !== "x") return;
      dx = curDx;
      const canGo = dx > 0 ? !!shownPrevWeekId : !!shownNextWeekId;
      const damped = canGo ? Math.max(-64, Math.min(64, dx * 0.35)) : Math.max(-18, Math.min(18, dx * 0.12));
      el.style.transform = `translateX(${damped}px)`;
    },
    { passive: true },
  );

  const finish = () => {
    if (!tracking) return;
    tracking = false;
    const wasX = locked === "x";
    locked = null;
    resetTransform();
    if (!wasX || Math.abs(dx) < 60) return;
    if (dx > 0 && shownPrevWeekId) {
      haptic("tick");
      goPrevWeek();
    } else if (dx < 0 && shownNextWeekId) {
      haptic("tick");
      goNextWeek();
    }
  };

  el.addEventListener("touchend", finish, { passive: true });
  el.addEventListener("touchcancel", () => {
    tracking = false;
    locked = null;
    resetTransform();
  });
}

export function initSchedule() {
  $("schedule").addEventListener("click", (e) => {
    const a = (e.target as HTMLElement).closest<HTMLAnchorElement>("a.hw-link");
    if (a) {
      e.preventDefault();
      openUrl(a.href);
    }
  });

  $("reload-pill").addEventListener("click", () => {
    if (view.kind !== "chapter") return;
    fetchWeek(currentQuarterId, currentIsLanding ? null : currentWeekId, { keepScroll: true, force: true });
  });

  $("week-pill").addEventListener("click", () => {
    if ($("week-pill").classList.contains("today-mode")) {
      goToday();
    }
  });

  $("marks-btn").addEventListener("click", () => {
    if (!newMarks.length) return;
    const manuals = getManualMarks();
    openSheet(
      `<div class="sheet-title">Новые отметки</div>` +
        newMarks
          .map((m, i) => {
            const iso = parseRuDate(m.date);
            const mine = iso ? manuals.find((x) => x.iso === iso && isSame(x.subject, m.subject)) : undefined;
            const warn = mine
              ? `<div class="sheet-sub manual-warn">Здесь у тебя стояла своя отметка ${mine.value}: теперь есть настоящая</div>`
              : "";
            return `<div class="new-mark" data-url="${i}">
              <div class="new-mark-info"><div class="new-mark-subj">${escapeHtml(shortSubject(m.subject))}</div>
              <div class="sheet-sub">${escapeHtml(m.date)}</div>${warn}</div>
              <div class="lesson-mark ${levelOfMark(m.value)}">${escapeHtml(m.value)}</div>
            </div>`;
          })
          .join(""),
      (el) => {
        closeSheet();
        goToMark(newMarks[Number(el.dataset.url)]);
      },
    );
  });

  initWeekSwipes();
}
