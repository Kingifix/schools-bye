import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { openUrl } from "@tauri-apps/plugin-opener";
import fileIcon from "./assets/icons/file-attachment.svg";

// ---------- types ----------

interface Lesson {
  number: number;
  subject: string;
  homework: string | null;
  mark: string | null;
  attachments_url: string | null;
}

interface Day {
  date: string;
  day_of_week: string;
  lessons: Lesson[];
}

interface ScheduleResponse {
  days: Day[];
  prev_week_id: string | null;
  next_week_id: string | null;
  current_week_label: string;
  week_id: string | null;
  quarter_id: string | null;
}

interface Quarter {
  id: string;
  label: string;
  is_current: boolean;
}

interface Attachment {
  name: string;
  download_url: string;
  size: string | null;
}

interface DetailSection {
  key: string;
  kind: string | null;
  text: string;
  created: string | null;
  updated: string | null;
}

interface LessonDetails {
  number: string;
  subject: string | null;
  mark: string | null;
  sections: DetailSection[];
  time_start: string | null;
  time_end: string | null;
}

interface DetailsResponse {
  monday: string;
  days: { date: string; lessons: LessonDetails[] }[];
}

interface NewMark {
  subject: string;
  date: string;
  value: string;
}

interface FinalCell {
  value: string | null;
  num: number | null;
  computed: boolean;
  predicted: boolean;
  count: number;
  marks: number[];
}

interface FinalRow {
  subject: string;
  full: string | null;
  /** Per half of the year: graded once (mark in column 2 / 4, column 1 / 3 empty). */
  halves?: [boolean, boolean];
  /** Older cached reports. */
  half?: boolean;
  quarters: FinalCell[];
  year: FinalCell;
}

interface SubjectMarks {
  subject: string;
  marks: number[];
  /** Half-year subjects: marks of the previous quarter of the same half. */
  prev: number[];
  half: boolean;
  avg: number;
}

interface FinalReport {
  quarter_labels: string[];
  rows: FinalRow[];
  current: { index: number; label: string; subjects: SubjectMarks[] } | null;
}

type View = { kind: "chapter"; index: number } | { kind: "final" } | { kind: "chrono" };

interface ManualMark {
  id: string;
  subject: string;
  /** Lesson date, YYYY-MM-DD. */
  iso: string;
  number: number;
  value: number;
  /** Quarter index. */
  q: number;
  /** How many real marks of the subject came before it (keeps the order without dates). */
  pos: number;
}

interface Item {
  v: number;
  prev?: boolean;
  manual?: string;
}

interface SubjView extends SubjectMarks {
  items: Item[];
}

// ---------- helpers ----------

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

const store = {
  get<T>(key: string): T | null {
    try {
      const v = localStorage.getItem(key);
      return v ? (JSON.parse(v) as T) : null;
    } catch {
      return null;
    }
  },
  set(key: string, value: unknown) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch {
      /* storage unavailable */
    }
  },
  clear() {
    try {
      localStorage.clear();
    } catch {
      /* ignore */
    }
  },
};

/** Short display name: "Физическая культура(Плавание)" → "Плавание", "Физ. к. и зд." → "Физ. к.",
 *  "Ист. Бел. в кон. всем. ист." → "Ист. Бел.". Data keeps the original name. */
interface NativeBridge {
  setLightBars(light: boolean): void;
  tick(level: number): void;
  thud(level: number): void;
  askNotifications(): void;
  canNotify(): boolean;
  openNotificationSettings(): void;
  testNotify(title: string, text: string): string;
  canExact(): boolean;
  openExactSettings(): void;
  openBatterySettings(): void;
  schedule(json: string): void;
  cancelAll(): void;
}
const native = () => (window as unknown as { AndroidNative?: NativeBridge }).AndroidNative;
const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
let iosCanNotify = true;

/** Soft haptic feedback: tick for taps, thud for long presses. */
let hapticLevel: number = store.get<number>("haptic") ?? 2; // 0 off, 1 soft, 2 strong
function haptic(kind: "tick" | "thud" = "tick") {
  if (hapticLevel <= 0) return;
  const n = native();
  if (n) {
    if (kind === "tick") n.tick(hapticLevel);
    else n.thud(hapticLevel);
  } else if (isIOS) {
    void invoke("ios_haptic", { kind, level: hapticLevel }).catch(() => {});
  } else navigator.vibrate?.(kind === "tick" ? 12 : 30);
}
document.addEventListener(
  "click",
  (e) => {
    const el = (e.target as HTMLElement).closest<HTMLElement>("button, [data-url], .lesson, .chrono-mark, .menu-item, a.hw-link");
    if (el && !(el as HTMLButtonElement).disabled && (el as HTMLElement).dataset?.url !== "haptic") haptic();
  },
  true,
);

/** Full subject names -> the short name used in the final table ("История Беларуси…" -> "Ист. Бел. в кон. всем. ист."). */
const fullToShort = new Map<string, string>();
function indexAliases(report: FinalReport) {
  for (const r of report.rows) if (r.full && r.full !== r.subject) fullToShort.set(r.full, r.subject);
}

function shortSubject(name: string): string {
  for (const [full, short] of fullToShort) {
    if (full === name || sameSubject(full, name)) {
      name = short;
      break;
    }
  }
  const paren = name.match(/\(\s*([^)]+?)\s*\)/);
  if (paren) return paren[1].charAt(0).toUpperCase() + paren[1].slice(1);
  if (/^физ(ическая)?\.?\s*к(ульт|\.)/i.test(name)) return "Физ. к.";
  // Abbreviated names ("Ист. Бел. в …"): keep the part before " в " / " и ".
  if (name.includes(".")) return name.replace(/\s+(в|и)\s+.*$/, "");
  return name;
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

type MarkColor = "red" | "yellow" | "green";
const MARK_COLORS: MarkColor[] = ["red", "yellow", "green"];
/** Default: red ≤7, yellow 8, green 9–10. Overridable in settings. */
const defaultColor = (m: number): MarkColor => (m <= 7 ? "red" : m === 8 ? "yellow" : "green");
let markColors: Record<string, MarkColor> = store.get<Record<string, MarkColor>>("mark-colors") ?? {};
const colorOf = (m: number): MarkColor => markColors[m] ?? defaultColor(m);

/** Averages are rounded first. */
function markLevel(value: number | null): string {
  if (value === null || Number.isNaN(value)) return "mark-neutral";
  const r = Math.min(10, Math.max(1, Math.round(value)));
  return `mark-${colorOf(r)}`;
}

function markNumbers(mark: string): number[] {
  return (mark.match(/\b(10|[1-9])\b/g) ?? []).map(Number);
}

function levelOfMark(mark: string): string {
  const nums = markNumbers(mark);
  if (nums.length === 0) return "mark-neutral";
  return markLevel(nums.reduce((a, b) => a + b, 0) / nums.length);
}

let toastTimer: number | undefined;
function toast(msg: string) {
  const t = $("toast");
  t.textContent = msg;
  t.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => t.classList.remove("show"), 2600);
}

function setBusy(busy: boolean) {
  $("progress-bar").classList.toggle("active", busy);
  $("reload-pill").classList.toggle("spinning", busy);
}

/** Shared error handling: expired session -> login screen. */
function handleError(e: unknown) {
  const msg = String(e);
  console.error(msg);
  if (msg.includes("SESSION_EXPIRED")) {
    showLogin("Сессия истекла, войдите снова");
  } else if (msg.includes("NETWORK")) {
    toast("Нет связи с schools.by");
  } else {
    toast("Ошибка: " + msg.slice(0, 80));
  }
}

// ---------- themes ----------

interface Theme {
  id: string;
  name: string;
  scheme: "dark" | "light";
  vars: Record<string, string>;
  builtin?: boolean;
}

/** Variables a theme may override (unknown keys in imported JSON are ignored). */
const THEME_KEYS = [
  "--background", "--foreground", "--card", "--card-2", "--muted-foreground", "--border", "--accent",
  "--red-bg", "--red-fg", "--yellow-bg", "--yellow-fg", "--green-bg", "--green-fg",
  "--danger", "--thumb", "--scrim", "--day-marker",
];

/** What the default dark theme looks like (hex approximations, for previews and the editor). */
const DARK_BASE: Record<string, string> = {
  "--background": "#0a0a0a", "--foreground": "#fafafa", "--card": "#171717", "--muted-foreground": "#a1a1a1",
  "--accent": "#6ea8fe", "--red-fg": "#ff8a80", "--yellow-fg": "#ffd36e", "--green-fg": "#8fe0a0",
};
const LIGHT_BASE: Record<string, string> = {
  "--background": "#f4f4f6", "--foreground": "#17171a", "--card": "#ffffff", "--muted-foreground": "#6a6a74",
  "--accent": "#2563eb", "--red-fg": "#c62a2f", "--yellow-fg": "#9a6700", "--green-fg": "#1a7f4b",
};

const BUILTIN_THEMES: Theme[] = [
  { id: "default", name: "Тёмная", scheme: "dark", vars: {}, builtin: true },
  { id: "oled", name: "OLED", scheme: "dark", vars: { "--background": "#000000", "--card": "#000000", "--card-2": "#000000" }, builtin: true },
  {
    id: "light",
    name: "Светлая",
    scheme: "light",
    builtin: true,
    vars: {
      "--background": "#f4f4f6", "--foreground": "#17171a", "--card": "#ffffff", "--card-2": "#e8e8ee",
      "--muted-foreground": "#6a6a74", "--border": "rgba(0, 0, 0, 0.1)", "--accent": "#2563eb",
      "--red-bg": "rgba(229, 72, 77, 0.14)", "--red-fg": "#c62a2f",
      "--yellow-bg": "rgba(245, 165, 36, 0.22)", "--yellow-fg": "#9a6700",
      "--green-bg": "rgba(48, 164, 108, 0.16)", "--green-fg": "#1a7f4b",
      "--danger": "#d92d20", "--thumb": "rgba(0, 0, 0, 0.3)", "--scrim": "rgba(0, 0, 0, 0.35)",
      "--day-marker": "rgba(0, 0, 0, 0.7)",
    },
  },
];

let customThemes: Theme[] = store.get<Theme[]>("themes") ?? [];
let themeId: string = store.get<string>("theme") ?? "default";
const allThemes = () => [...BUILTIN_THEMES, ...customThemes];
const currentTheme = () => allThemes().find((t) => t.id === themeId) ?? BUILTIN_THEMES[0];

/** Valid, safe theme from untrusted JSON (name + vars); null if nothing usable. */
function sanitizeTheme(raw: unknown): Omit<Theme, "id"> | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as { name?: unknown; scheme?: unknown; vars?: unknown };
  const name = typeof o.name === "string" ? o.name.trim().slice(0, 30) : "";
  if (!name || !o.vars || typeof o.vars !== "object") return null;
  const vars: Record<string, string> = {};
  for (const [key, v] of Object.entries(o.vars as Record<string, unknown>)) {
    const k = key.startsWith("--") ? key : `--${key}`;
    if (!THEME_KEYS.includes(k) || typeof v !== "string") continue;
    const val = v.trim();
    if (val.length > 100 || !CSS.supports("color", val)) continue;
    vars[k] = val;
  }
  if (!Object.keys(vars).length) return null;
  return { name, scheme: o.scheme === "light" ? "light" : "dark", vars };
}

let appliedKeys: string[] = [];
function applyTheme(t: Pick<Theme, "scheme" | "vars">) {
  const root = document.documentElement;
  for (const k of appliedKeys) root.style.removeProperty(k);
  const vars = { ...t.vars, "--icon-filter": t.scheme === "light" ? "none" : "invert(1)" };
  appliedKeys = Object.keys(vars);
  for (const [k, v] of Object.entries(vars)) root.style.setProperty(k, v);
  root.style.colorScheme = t.scheme;
  native()?.setLightBars(t.scheme === "light");
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", t.vars["--background"] ?? "#0f0f10");
}

function selectTheme(id: string) {
  themeId = id;
  store.set("theme", id);
  applyTheme(currentTheme());
}

applyTheme(currentTheme());

/** Any CSS color -> #rrggbb (for <input type=color>). */
function toHex(css: string): string {
  const c = document.createElement("canvas");
  c.width = c.height = 1;
  const g = c.getContext("2d");
  if (!g) return "#000000";
  g.fillStyle = "#000";
  g.fillStyle = css;
  g.fillRect(0, 0, 1, 1);
  const [r, gr, b] = g.getImageData(0, 0, 1, 1).data;
  return "#" + [r, gr, b].map((x) => x.toString(16).padStart(2, "0")).join("");
}

// ---------- state ----------

let quarters: Quarter[] = store.get<Quarter[]>("quarters") ?? [];
let view: View = { kind: "chapter", index: -1 };
let currentQuarterId: string | null = null;
let currentWeekId: string | null = null;
let currentIsLanding = true;
let requestSeq = 0;
const weekCache = new Map<string, ScheduleResponse>();
const cacheKey = (q: string | null, w: string | null) => `${q ?? "-"}|${w ?? "landing"}`;

function chapterLabel(i: number) {
  return `${i + 1} четверть`;
}

// ---------- header menu ----------

function renderMenu() {
  const menu = $("view-menu");
  const items: string[] = [];
  for (let i = 0; i < 4; i++) {
    const q = quarters[i];
    const active = view.kind === "chapter" && view.index === i;
    items.push(
      `<button class="menu-item${active ? " active" : ""}" data-index="${i}" ${q ? "" : "disabled"}>
        <span>${chapterLabel(i)}</span>${q?.is_current ? '<span class="menu-dot"></span>' : ""}
      </button>`,
    );
  }
  items.push(
    `<button class="menu-item${view.kind === "final" ? " active" : ""}" data-final="1"><span>Итоги</span></button>`,
  );
  menu.innerHTML = items.join("");
  $("view-label").textContent =
    view.kind === "final" ? "Итоги" : view.kind === "chrono" ? "Хронология" : view.index >= 0 ? chapterLabel(view.index) : "Четверть";
}

function toggleMenu(open?: boolean) {
  const isOpen = open ?? !document.body.classList.contains("menu-open");
  document.body.classList.toggle("menu-open", isOpen);
  $("title-btn").setAttribute("aria-expanded", String(isOpen));
}

$("title-btn").addEventListener("click", () => toggleMenu());
$("menu-backdrop").addEventListener("click", () => toggleMenu(false));
$("view-menu").addEventListener("click", (e) => {
  const btn = (e.target as HTMLElement).closest<HTMLButtonElement>(".menu-item");
  if (!btn || btn.disabled) return;
  toggleMenu(false);
  if (btn.dataset.final) {
    showFinal();
  } else {
    const i = Number(btn.dataset.index);
    const q = quarters[i];
    if (q) openChapter(i, q.id);
  }
});

function setView(v: View) {
  view = v;
  const isFinal = v.kind === "final";
  const isChrono = v.kind === "chrono";
  $("schedule-view").hidden = isFinal || isChrono;
  $("final-view").hidden = !isFinal;
  $("chrono-view").hidden = !isChrono;
  $("week-nav").classList.toggle("hidden", isFinal || isChrono);
  if (isFinal || isChrono) window.scrollTo({ top: 0, behavior: "instant" });
  renderMenu();
}

async function loadQuarters() {
  try {
    const q = await invoke<Quarter[]>("fetch_quarters");
    if (q.length) {
      quarters = q;
      store.set("quarters", q);
    }
  } catch (e) {
    handleError(e);
  }
  syncChapterFromQuarter();
}

function syncChapterFromQuarter() {
  if (view.kind !== "chapter") return;
  const idx = quarters.findIndex((q) => q.id === currentQuarterId);
  view = { kind: "chapter", index: idx >= 0 ? idx : quarters.findIndex((q) => q.is_current) };
  renderMenu();
}

// ---------- schedule ----------

function openChapter(index: number, quarterId: string) {
  setView({ kind: "chapter", index });
  fetchWeek(quarterId, null, { scrollToToday: true });
}

async function fetchWeek(
  quarterId: string | null,
  weekId: string | null,
  opts: { keepScroll?: boolean; scrollToToday?: boolean; force?: boolean } = {},
) {
  const seq = ++requestSeq;
  autoPending = autoscroll && !!opts.scrollToToday;
  const key = cacheKey(quarterId, weekId);
  const cached = weekCache.get(key);
  const scrollBefore = window.scrollY;

  // Instant render from cache, then revalidate in the background.
  if (cached && !opts.force) {
    applyWeek(cached, weekId === null, opts.keepScroll ? scrollBefore : null, !!opts.scrollToToday);
  }

  // Lesson details come from api.schools.by — a different host, so it runs in parallel.
  const landing = weekId === null && quarterId === null;
  loadDetails(landing ? null : weekId, !!opts.force).then(() => {
    if (seq === requestSeq) markLessonsWithNotes();
  });

  setBusy(true);
  try {
    const res = await invoke<ScheduleResponse>("fetch_schedule", { weekId, quarterId });
    if (seq !== requestSeq) return;
    // Quarter landing pages: the week id is only known now.
    if (!landing && weekId === null && res.week_id && !details.has("landing") && !detailsReady.has(res.week_id)) {
      loadDetails(res.week_id).then(() => {
        if (seq === requestSeq) markLessonsWithNotes();
      });
    }
    weekCache.set(key, res);
    if (res.week_id) weekCache.set(cacheKey(res.quarter_id, res.week_id), res);
    if (weekId === null && quarterId === null) store.set("last-week", res);

    const changed = !cached || JSON.stringify(cached) !== JSON.stringify(res);
    if (changed || opts.force) {
      const keep = cached || opts.keepScroll ? window.scrollY : null;
      applyWeek(res, weekId === null, keep, !cached && !!opts.scrollToToday);
    }
    // Quarters come from the same page on the backend, so this costs no extra request.
    if (quarterId === null) loadQuarters();
    markLessonsWithNotes();
    // Next request to the site only after the week is done: one at a time.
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

// ---------- lesson details (REST API) ----------

const details = new Map<string, Promise<DetailsResponse | null>>();
/** Same data, resolved: lets a re-render draw note badges synchronously (no layout jump). */
const detailsReady = new Map<string, DetailsResponse>();
let apiTokenMissing = false;

const DETAILS_TTL = 30 * 60_000;
function loadDetails(weekId: string | null, force = false): Promise<DetailsResponse | null> {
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
      if (weekId) store.set(`details:${weekId}`, { at: Date.now(), data: r });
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

/** Details for the week on screen (waits for an in-flight request). */
async function currentDetails(): Promise<DetailsResponse | null> {
  if (currentIsLanding && details.has("landing")) {
    const d = await details.get("landing")!;
    if (d && (!currentWeekId || d.monday === currentWeekId)) return d;
  }
  if (currentWeekId) return loadDetails(currentWeekId);
  return loadDetails(null);
}

function isoAddDays(iso: string, n: number): string {
  const [y, m, d] = iso.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return t.toISOString().slice(0, 10);
}

function findLessonDetails(det: DetailsResponse, dayIndex: number, day: Day, lesson: Lesson): LessonDetails | null {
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

function linkify(text: string): string {
  return escapeHtml(text).replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1" class="hw-link">$1</a>');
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
  if (!body || !document.body.classList.contains("sheet-open")) return;
  const info = det ? findLessonDetails(det, dayIndex, day, lesson) : null;
  let html = "";
  // Note type + text right under the title: "тематический контроль · кр".
  const note = info?.sections.find((s) => s.key === "note");
  const noteBox = document.getElementById("det-note");
  if (note && noteBox) noteBox.innerHTML = `<span class="det-note-chip">${escapeHtml(noteLabel(note))}</span>`;
  // A short note is fully shown in the chip; only long ones also get their own section.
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
          ? "Чтобы видеть темы уроков и заметки, выйди и войди заново."
          : "Не удалось загрузить тему урока и заметки."
      }</p>`;
    } else {
      html += `<p class="sheet-sub">Учитель не добавил тему или заметку.</p>`;
    }
  }
  body.innerHTML = html;
}

function noteLabel(note: DetailSection): string {
  const short = note.text.length <= 40 ? note.text : "";
  return [note.kind, short].filter(Boolean).join(" · ") || "заметка";
}

/** Details of the week on screen if they are already loaded. */
function readyDetails(): DetailsResponse | null {
  if (currentIsLanding) {
    const d = detailsReady.get("landing");
    if (d && (!currentWeekId || d.monday === currentWeekId)) return d;
  }
  return currentWeekId ? (detailsReady.get(currentWeekId) ?? null) : null;
}

/** Badge under the subject for lessons with a teacher note (e.g. "Тематический контроль"). */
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

const hhmm = (t: string) => t.replace(/^0/, "");
const toMin = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));

/** Lesson time right after the subject name, small: "8:30–9:15". */
function applyTime(row: HTMLElement, info: LessonDetails) {
  if (!info.time_start || row.querySelector(".lesson-time")) return;
  const span = document.createElement("span");
  span.className = "lesson-time";
  span.textContent = info.time_end ? `${hhmm(info.time_start)}–${hhmm(info.time_end)}` : hhmm(info.time_start);
  row.querySelector(".lesson-subject")?.appendChild(span);
  if (info.time_end) row.dataset.end = String(toMin(info.time_end));
}

async function markLessonsWithNotes() {
  const det = await currentDetails();
  if (det) applyNotes(det);
  // The second API changes card heights (notes, times): re-align the auto-scroll.
  if (det) alignSchedule();
}

const rowLessons = new WeakMap<HTMLElement, { day: Day; dayIndex: number; lesson: Lesson }>();

// ---------- new marks ----------

let newMarks: NewMark[] = [];
let lastMarksCheck = 0;

async function checkNewMarks(force = false) {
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
      lastFinalAt = 0;
      store.set("final-at", 0);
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
      if (view.kind === "final") {
        void showFinal(false);
      } else if (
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

$("marks-btn").addEventListener("click", () => {
  if (!newMarks.length) return;
  openSheet(
    `<div class="sheet-title">Новые отметки</div>` +
      newMarks
        .map(
          (m, i) => {
            const iso = parseRuDate(m.date);
            const mine = iso ? manualMarks.find((x) => x.iso === iso && isSame(x.subject, m.subject)) : undefined;
            const warn = mine ? `<div class="sheet-sub manual-warn">Здесь у тебя стояла своя отметка ${mine.value}: теперь есть настоящая</div>` : "";
            return `<div class="new-mark" data-url="${i}">
            <div class="new-mark-info"><div class="new-mark-subj">${escapeHtml(shortSubject(m.subject))}</div>
            <div class="sheet-sub">${escapeHtml(m.date)}</div>${warn}</div>
            <div class="lesson-mark ${levelOfMark(m.value)}">${escapeHtml(m.value)}</div>
          </div>`;
          },
        )
        .join(""),
    (el) => {
      closeSheet();
      goToMark(newMarks[Number(el.dataset.url)]);
    },
  );
});

const MONTHS = ["янв", "фев", "мар", "апр", "ма", "июн", "июл", "авг", "сен", "окт", "ноя", "дек"];

/** "16 ноября 2026 г." / "16.11.2026" -> "2026-11-16" */
function parseRuDate(s: string): string | null {
  const num = s.match(/(\d{1,2})\.(\d{1,2})\.(\d{4})/);
  let d: number, m: number, y: number;
  if (num) {
    [d, m, y] = [Number(num[1]), Number(num[2]), Number(num[3])];
  } else {
    const w = s.toLowerCase().match(/(\d{1,2})\s+([а-яё]+)\s+(\d{4})/);
    if (!w) return null;
    // "мая" must not be caught by "мар": check the longer prefixes first
    const idx = MONTHS.findIndex((p) => (p === "ма" ? w[2] === "мая" || w[2] === "май" : w[2].startsWith(p)));
    if (idx < 0) return null;
    [d, m, y] = [Number(w[1]), idx + 1, Number(w[3])];
  }
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

function mondayOf(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  const wd = (new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7; // 0 = Monday
  return isoAddDays(iso, -wd);
}

function tokens(s: string): string[] {
  return s.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
}

/** "Ист. Бел. в кон. всем. ист." matches "История Беларуси в контексте всемирной истории". */
function sameSubject(a: string, b: string): boolean {
  const [ta, tb] = [tokens(a), tokens(b)];
  return ta.length > 0 && ta.length === tb.length && ta.every((x, i) => x.startsWith(tb[i]) || tb[i].startsWith(x));
}

/** Set by goToMark: which day / lesson to scroll to after the week renders. */
let pendingFocus: { dom: number; subject: string; value: string } | null = null;

function focusDay(f: typeof pendingFocus) {
  if (!f) return;
  const header = document.querySelector<HTMLElement>(`.day-header[data-dom="${f.dom}"]`);
  if (!header) return;
  const headerH = $("app-header").offsetHeight;
  window.scrollTo({ top: header.getBoundingClientRect().top + window.scrollY - headerH, behavior: "instant" });
  // Highlight the lesson the mark belongs to.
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

function jumpToDay(quarterId: string | null, weekId: string, dom: number, subject: string, value: string) {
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

function applyWeek(res: ScheduleResponse, isLanding: boolean, keepScroll: number | null, scrollToToday: boolean) {
  currentQuarterId = res.quarter_id;
  currentWeekId = res.week_id;
  currentIsLanding = isLanding;
  if (view.kind === "chapter" && view.index < 0) syncChapterFromQuarter();
  shownWeekId = res.week_id ?? (isLanding ? mondayOf(todayIso()) : null);
  shownNextWeekId = res.next_week_id;

  renderSchedule(res.days, keepScroll === null && scrollToToday);

  const prev = $<HTMLButtonElement>("prev-week");
  const next = $<HTMLButtonElement>("next-week");
  prev.disabled = !res.prev_week_id;
  next.disabled = !res.next_week_id;
  prev.onclick = () => {
    if (!res.prev_week_id) return;
    weekToast(res.prev_week_id);
    fetchWeek(res.quarter_id, res.prev_week_id);
  };
  next.onclick = () => {
    if (!res.next_week_id) return;
    weekToast(res.next_week_id);
    fetchWeek(res.quarter_id, res.next_week_id);
  };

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

$("reload-pill").addEventListener("click", () => {
  if (view.kind === "final") return;
  fetchWeek(currentQuarterId, currentIsLanding ? null : currentWeekId, { keepScroll: true, force: true });
});

function isToday(day: Day): boolean {
  const now = new Date();
  const m = day.date.match(/(\d{1,2})\.(\d{1,2})/);
  if (m) return Number(m[1]) === now.getDate() && Number(m[2]) === now.getMonth() + 1;
  const wd = now.toLocaleDateString("ru-RU", { weekday: "long" }).toLowerCase();
  return currentIsLanding && day.day_of_week.toLowerCase() === wd;
}

let shownDays: Day[] | null = null;
let shownWeekId: string | null = null;
let shownNextWeekId: string | null = null;

const pad2 = (n: number) => String(n).padStart(2, "0");
function todayIso(): string {
  const n = new Date();
  return `${n.getFullYear()}-${pad2(n.getMonth() + 1)}-${pad2(n.getDate())}`;
}

/** "2026-12-07" -> "7.12–13.12" (Monday to Sunday). */
function weekRange(monday: string): string {
  const fmt = (iso: string) => `${Number(iso.slice(8, 10))}.${Number(iso.slice(5, 7))}`;
  return `${fmt(monday)}–${fmt(isoAddDays(monday, 6))}`;
}

let weekToastTimer: number | undefined;
function weekToast(monday: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(monday)) return;
  const t = $("week-toast");
  t.textContent = weekRange(monday);
  t.classList.add("show");
  clearTimeout(weekToastTimer);
  weekToastTimer = window.setTimeout(() => t.classList.remove("show"), 1800);
}

/** ISO date of a rendered day (the page shows "7.12"). */
function isoOfDay(day: Day, dayIndex: number, weekId: string | null = shownWeekId): string | null {
  if (!weekId) return null;
  const m = day.date.match(/(\d{1,2})\.(\d{1,2})/);
  if (!m) {
    const wd = ["пн", "вт", "ср", "чт", "пт", "сб", "вс"].findIndex((p) => day.day_of_week.toLowerCase().startsWith(p));
    return isoAddDays(weekId, wd >= 0 ? wd : dayIndex);
  }
  let y = Number(weekId.slice(0, 4));
  const mo = Number(m[2]);
  if (mo < Number(weekId.slice(5, 7)) - 6) y++;
  return `${y}-${pad2(mo)}-${pad2(Number(m[1]))}`;
}

// ---------- auto-scroll ----------

let autoscroll = store.get<boolean>("autoscroll") ?? true;
/** True from opening a week until the user touches the screen: layout changes re-align the position. */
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

/** When the lesson ends (minutes). Without API times: 8:30 start, 55-minute step. */
function lessonEnd(row: HTMLElement): number {
  const e = Number(row.dataset.end);
  if (e) return e;
  const n = rowLessons.get(row)?.lesson.number ?? 1;
  return 510 + (n - 1) * 55 + 45;
}

/**
 * Current / next lesson goes to the top; after the last lesson — the next school day
 * (after the last day of the week — the next week).
 */
function alignSchedule() {
  if (!autoPending || view.kind !== "chapter" || !dayEls.length) return;
  const headerH = $("app-header").offsetHeight;
  const goTo = (el: HTMLElement | null) =>
    window.scrollTo({ top: el ? el.getBoundingClientRect().top + window.scrollY - headerH : 0, behavior: "instant" });
  const today = todayIso();
  const now = new Date();
  const nowMin = now.getHours() * 60 + now.getMinutes();
  const isos = dayEls.map((d) => isoOfDay(d.day, d.dayIndex));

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
    weekToast(shownNextWeekId);
    fetchWeek(currentQuarterId, shownNextWeekId, { scrollToToday: true });
    return;
  }
  goTo(target);
}

function renderSchedule(days: Day[], scrollToToday: boolean) {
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
        if (window.getSelection()?.toString()) return; // user is selecting homework text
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

$("schedule").addEventListener("click", (e) => {
  const a = (e.target as HTMLElement).closest<HTMLAnchorElement>("a.hw-link");
  if (a) {
    e.preventDefault();
    openUrl(a.href);
  }
});

// ---------- attachments / bottom sheet ----------

/** Long press (~0.5 s) on `el` (or a `selector` match inside it); the click that follows is swallowed. */
function onLongPress(el: HTMLElement, cb: (target: HTMLElement) => void, selector?: string) {
  let timer = 0;
  let x = 0;
  let y = 0;
  let fired = false;
  const cancel = () => clearTimeout(timer);
  el.addEventListener("pointerdown", (e) => {
    const target = selector ? (e.target as HTMLElement).closest<HTMLElement>(selector) : el;
    if (!target) return;
    fired = false;
    x = e.clientX;
    y = e.clientY;
    cancel();
    timer = window.setTimeout(() => {
      fired = true;
      haptic("thud");
      cb(target);
    }, 500);
  });
  el.addEventListener("pointermove", (e) => {
    if (Math.abs(e.clientX - x) > 10 || Math.abs(e.clientY - y) > 10) cancel();
  });
  el.addEventListener("pointerup", cancel);
  el.addEventListener("pointercancel", cancel);
  el.addEventListener("contextmenu", (e) => e.preventDefault());
  el.addEventListener(
    "click",
    (e) => {
      if (!fired) return;
      fired = false;
      e.preventDefault();
      e.stopImmediatePropagation();
    },
    true,
  );
}

function ensureSheetProgress() {
  let bar = document.querySelector<HTMLElement>(".sheet-progress");
  if (!bar) {
    bar = document.createElement("div");
    bar.className = "sheet-progress";
    bar.innerHTML = '<div class="sheet-progress-fill"></div>';
    document.body.appendChild(bar);
  }
  return bar;
}
let sheetBarTimer = 0;
function paintSheetProgress() {
  const sheet = $("sheet");
  const bar = ensureSheetProgress();
  const max = sheet.scrollHeight - sheet.clientHeight;
  if (max <= 4 || !document.body.classList.contains("sheet-open")) { bar.classList.remove("show"); return; }
  bar.classList.add("show");
  window.clearTimeout(sheetBarTimer);
  sheetBarTimer = window.setTimeout(() => bar.classList.remove("show"), 1200);
  const rect = sheet.getBoundingClientRect();
  const top = rect.top + 14;
  const track = rect.height - 28;
  bar.style.top = top + "px";
  bar.style.height = track + "px";
  const fill = bar.querySelector<HTMLElement>(".sheet-progress-fill")!;
  const h = Math.max(24, (track * sheet.clientHeight) / sheet.scrollHeight);
  const y = (track - h) * (sheet.scrollTop / max);
  fill.style.height = h + "px";
  fill.style.transform = "translateY(" + y + "px)";
  bar.classList.add("show");
}
$("sheet").addEventListener("scroll", paintSheetProgress, { passive: true });

function openSheet(html: string, onClick?: (el: HTMLElement) => void) {
  const sheet = $("sheet");
  sheet.innerHTML = html;
  sheet.scrollTop = 0;
  ensureSheetProgress();
  paintSheetProgress();
  sheetLongPress = null;
  sheet.onclick = (e) => {
    const link = (e.target as HTMLElement).closest<HTMLAnchorElement>("a.hw-link");
    if (link) {
      e.preventDefault();
      openUrl(link.href);
      return;
    }
    const el = (e.target as HTMLElement).closest<HTMLElement>("[data-url]");
    if (el && onClick) onClick(el);
  };
  document.body.classList.add("sheet-open");
}
function closeSheet() {
  document.body.classList.remove("sheet-open");
  document.querySelector(".sheet-progress")?.classList.remove("show");
  if (draftActive) {
    draftActive = false;
    draftBuild = null;
    applyTheme(currentTheme());
  }
}
$("sheet-backdrop").addEventListener("click", closeSheet);
// Long press on a file in the sheet → share it.
let sheetLongPress: ((el: HTMLElement) => void) | null = null;
onLongPress($("sheet"), (el) => sheetLongPress?.(el), "[data-url]");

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
    sheetLongPress = (el) => {
      closeSheet();
      openFile(files[Number(el.dataset.url)], true);
    };
  } catch (e) {
    handleError(e);
  }
}

// ---------- final ----------

let finalLoading = false;
let lastReport: FinalReport | null = store.get<FinalReport>("last-final");
if (lastReport) indexAliases(lastReport);

const halvesOf = (r: FinalRow): [boolean, boolean] => r.halves ?? [!!r.half, !!r.half];

function periodLabel(row: FinalRow, col: number): string {
  if (col === 4) return "Год";
  return halvesOf(row)[col >> 1] ? `${(col >> 1) + 1} полугодие` : chapterLabel(col);
}

function cellHtml(c: FinalCell, rowIdx: number, col: number): string {
  if (!c.value) return `<td class="empty-cell">·</td>`;
  const cls = `${markLevel(c.num)}${c.computed ? " computed" : ""}`;
  return `<td><button class="final-chip ${cls}" data-row="${rowIdx}" data-col="${col}">${escapeHtml(c.value)}</button></td>`;
}

function rowCells(r: FinalRow, i: number): string {
  // A half graded once: its mark stands in the half's second column (2 / 4), the first stays blank.
  const halves = halvesOf(r);
  return r.quarters
    .map((c, q) => (halves[q >> 1] && q % 2 === 0 ? `<td class="blank-cell"></td>` : cellHtml(c, i, q)))
    .join("");
}

// ---------- goal (target mark for the current period) ----------

let goal: number | null = store.get<number>("goal");
/** subject -> chosen plan key ("even+1", "only:9"), shown instead of the cheapest plan. */
let goalPins: Record<string, string> = store.get<Record<string, string>>("goal-pins") ?? {};
/** subject -> own goal (0 = no goal for it); overrides the common one. */
let subjectGoals: Record<string, number> = store.get<Record<string, number>>("subject-goals") ?? {};
const goalOf = (subject: string): number | null =>
  subject in subjectGoals ? subjectGoals[subject] || null : goal;
const MAX_PLAN = 40;
const CHECK_SVG = `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>`;

interface Plan {
  key: string;
  marks: number[];
}

/**
 * The period mark is the rounded average, so goal g needs avg ≥ g − 0.5,
 * i.e. 2·sum ≥ (2g − 1)·n. Positive deficit = not reached yet.
 */
const deficit = (sum: number, n: number, g: number) => (2 * g - 1) * n - 2 * sum;

function minCount(sum: number, n: number, g: number): number {
  const d = deficit(sum, n, g);
  if (d <= 0 && n > 0) return 0;
  return Math.max(1, Math.ceil(d / (21 - 2 * g)));
}

/** k new marks with the smallest total, spread as evenly as possible (lowest top mark). */
function evenPlan(sum: number, n: number, g: number, k: number): number[] | null {
  const need = Math.max(k, Math.ceil(((2 * g - 1) * (n + k) - 2 * sum) / 2));
  if (need > 10 * k) return null;
  const base = Math.floor(need / k);
  const r = need % k;
  return [...Array<number>(r).fill(base + 1), ...Array<number>(k - r).fill(base)];
}

/** Only marks `m` (m ≥ g). */
function onlyPlan(sum: number, n: number, g: number, m: number): number[] | null {
  if (m < g) return null;
  const k = Math.max(1, Math.ceil(deficit(sum, n, g) / (2 * m - 2 * g + 1)));
  return k <= MAX_PLAN ? Array<number>(k).fill(m) : null;
}

function plans(sum: number, n: number, g: number): Plan[] {
  const k0 = minCount(sum, n, g);
  if (k0 === 0 || k0 > MAX_PLAN) return [];
  const out: Plan[] = [];
  const seen = new Set<string>();
  const push = (key: string, marks: number[] | null) => {
    if (!marks) return;
    const sig = marks.join(",");
    if (seen.has(sig)) return;
    seen.add(sig);
    out.push({ key, marks });
  };
  for (let d = 0; d < 5 && k0 + d <= MAX_PLAN; d++) push(`even+${d}`, evenPlan(sum, n, g, k0 + d));
  for (let m = 10; m >= g; m--) push(`only:${m}`, onlyPlan(sum, n, g, m));
  return out.sort((a, b) => a.marks.length - b.marks.length || Math.max(...a.marks) - Math.max(...b.marks));
}

function planFor(key: string, sum: number, n: number, g: number): number[] | null {
  const k0 = minCount(sum, n, g);
  if (k0 === 0 || k0 > MAX_PLAN) return null;
  const even = key.match(/^even\+(\d+)$/);
  if (even) return evenPlan(sum, n, g, Math.min(MAX_PLAN, k0 + Number(even[1])));
  const only = key.match(/^only:(\d+)$/);
  if (only) return onlyPlan(sum, n, g, Number(only[1]));
  return null;
}

/** [9, 9, 8] -> "9×2 8" as chips. */
function planChips(marks: number[]): string {
  const groups: [number, number][] = [];
  for (const m of marks) {
    const last = groups[groups.length - 1];
    if (last && last[0] === m) last[1]++;
    else groups.push([m, 1]);
  }
  return groups
    .map(([m, c]) => `<span class="plan-mark ${markLevel(m)}">${m}${c > 1 ? `<small>×${c}</small>` : ""}</span>`)
    .join("");
}

const allMarks = (s: SubjView) => s.items.map((i) => i.v);
const sumOf = (a: number[]) => a.reduce((x, y) => x + y, 0);

function goalHint(s: SubjView, i: number): string {
  const goal = goalOf(s.subject);
  if (goal === null) return "";
  const all = allMarks(s);
  const [sum, n] = [sumOf(all), all.length];
  const k0 = minCount(sum, n, goal);
  let inner: string;
  if (k0 === 0) inner = `<span class="goal-ok">${CHECK_SVG}${goal}</span>`;
  else if (k0 > MAX_PLAN) inner = `<span class="goal-ok">${MAX_PLAN}+</span>`;
  else {
    const pin = goalPins[s.subject];
    const marks = (pin && planFor(pin, sum, n, goal)) || evenPlan(sum, n, goal, k0)!;
    inner = planChips(marks);
  }
  return `<button class="goal-hint" data-goal="${i}"><span class="goal-br">(</span>${inner}<span class="goal-br">)</span></button>`;
}

function renderGoalButton() {
  $("goal-label").textContent = goal === null ? "Цель" : `Цель ${goal}`;
  $("final-goal").classList.toggle("on", goal !== null);
}

function chooseGoal() {
  const opts = [10, 9, 8, 7, 6, 5, 4]
    .map((g) => `<button class="goal-opt ${markLevel(g)}${g === goal ? " picked" : ""}" data-url="${g}">${g}</button>`)
    .join("");
  openSheet(
    `<div class="sheet-title">Целевая отметка</div>
     <p class="sheet-sub">Покажу у каждого предмета, какие отметки нужно получить, чтобы выйти на цель. Зажми предмет, чтобы задать ему свою цель.</p>
     <div class="goal-grid">${opts}</div>
     <button class="goal-off" data-url="off">Без цели</button>`,
    (el) => {
      const v = el.dataset.url!;
      goal = v === "off" ? null : Number(v);
      store.set("goal", goal);
      closeSheet();
      renderGoalButton();
      if (lastReport) renderCurrent(lastReport);
    },
  );
}

function chooseSubjectGoal(s: SubjView) {
  const own = s.subject in subjectGoals;
  const cur = goalOf(s.subject);
  const opts = [10, 9, 8, 7, 6, 5, 4]
    .map((g) => `<button class="goal-opt ${markLevel(g)}${own && g === cur ? " picked" : ""}" data-url="${g}">${g}</button>`)
    .join("");
  openSheet(
    `<div class="sheet-title">Цель · ${escapeHtml(shortSubject(s.subject))}</div>
     <p class="sheet-sub">Только для этого предмета.</p>
     <div class="goal-grid">${opts}</div>
     <button class="goal-off${own ? "" : " picked"}" data-url="common">Как у всех${goal === null ? " (без цели)" : ` (${goal})`}</button>
     <button class="goal-off${own && cur === null ? " picked" : ""}" data-url="off">Без цели</button>`,
    (el) => {
      const v = el.dataset.url!;
      if (v === "common") delete subjectGoals[s.subject];
      else subjectGoals[s.subject] = v === "off" ? 0 : Number(v);
      store.set("subject-goals", subjectGoals);
      closeSheet();
      if (lastReport) renderCurrent(lastReport);
    },
  );
}

function showGoalDetails(s: SubjView) {
  const g = goalOf(s.subject);
  if (g === null) return;
  const all = allMarks(s);
  const [sum, n] = [sumOf(all), all.length];
  const avg = n ? sum / n : 0;
  const title = `<div class="sheet-title">${escapeHtml(shortSubject(s.subject))} → ${g}</div>`;
  const sub = `<p class="sheet-sub">Сейчас ${n ? avg.toFixed(2) : "—"} · ${n} отм.${s.half ? " за полугодие" : ""}. Для ${g} нужно среднее от ${(g - 0.5).toFixed(1)}.</p>`;
  const d = deficit(sum, n, g);

  if (n > 0 && d <= 0) {
    // Reached: how many lower marks it can take.
    const lines: string[] = [];
    for (let v = g - 1; v >= Math.max(1, g - 3); v--) {
      const j = Math.floor(-d / (2 * g - 1 - 2 * v));
      lines.push(
        `<div class="plan-row static"><span class="plan-mark ${markLevel(v)}">${v}</span><span class="plan-info">${
          j > 0 ? `выдержит ещё ${j} шт.` : "уже опасно"
        }</span></div>`,
      );
    }
    openSheet(`${title}${sub}<p class="goal-done">${CHECK_SVG}Цель достигнута</p><div class="det-label plan-caption">Запас</div>${lines.join("")}`);
    return;
  }

  const list = plans(sum, n, g);
  const render = () => {
    const pin = goalPins[s.subject];
    const rows = list
      .map((p) => {
        const after = (sum + sumOf(p.marks)) / (n + p.marks.length);
        const picked = pin ? pin === p.key : p === list[0];
        return `<div class="plan-row${picked ? " picked" : ""}" data-url="${p.key}">
          <span class="plan-chips">${planChips(p.marks)}</span>
          <span class="plan-info">${p.marks.length} отм. → ${after.toFixed(2)}</span>
        </div>`;
      })
      .join("");
    openSheet(
      `${title}${sub}${
        rows || `<p class="sheet-sub">Нужно больше ${MAX_PLAN} отметок.</p>`
      }<p class="sheet-sub plan-foot">Выбери вариант — он будет показан в списке. Зажми предмет, чтобы сменить его цель.</p>`,
      (el) => {
        const key = el.dataset.url!;
        if (key === list[0]?.key) delete goalPins[s.subject];
        else goalPins[s.subject] = key;
        store.set("goal-pins", goalPins);
        if (lastReport) renderCurrent(lastReport);
        render();
      },
    );
  };
  render();
}

$("final-goal").addEventListener("click", chooseGoal);
$("current-wrap").addEventListener("click", (e) => {
  const target = e.target as HTMLElement;
  const manual = target.closest<HTMLElement>(".cur-mark.manual");
  if (manual?.dataset.manual) return editManual(manual.dataset.manual);
  const btn = target.closest<HTMLElement>(".goal-hint");
  const s = btn && lastReport && viewSubjects(lastReport)[Number(btn.dataset.goal)];
  if (s) showGoalDetails(s);
});
// Long press on a subject (its marks or the hint) → menu: own goal / hide.
onLongPress(
  $("current-wrap"),
  (row) => {
    const s = lastReport && viewSubjects(lastReport)[Number(row.dataset.i)];
    if (s) subjectMenu(s);
  },
  ".cur-row",
);

function subjectMenu(s: SubjView) {
  openSheet(
    `<div class="sheet-title">${escapeHtml(shortSubject(s.subject))}</div>
     <button class="set-btn" data-url="goal">Своя цель для предмета</button>
     <button class="set-btn" data-url="hide" style="margin-top:8px">Скрыть предмет</button>
     <p class="sheet-sub">Скрытые предметы можно вернуть в настройках.</p>`,
    (el) => {
      closeSheet();
      if (el.dataset.url === "goal") return chooseSubjectGoal(s);
      hiddenSubjects.push(s.subject);
      store.set("hidden-subjects", hiddenSubjects);
      if (lastReport) renderFinal(lastReport);
      toast(`«${shortSubject(s.subject)}» скрыт`);
    },
  );
}

const isSame = (a: string, b: string) => a === b || sameSubject(a, b);
/** Marks needed for the quarter attestation (half-year subjects: two quarters, so more). */
const NEED_QUARTER = 3;
const NEED_HALF = 3;

let manualMarks: ManualMark[] = store.get<ManualMark[]>("manual-marks") ?? [];
let hiddenSubjects: string[] = store.get<string[]>("hidden-subjects") ?? [];
const isHidden = (name: string) => hiddenSubjects.some((h) => isSame(h, name));

/** Report subjects with own (manual) marks mixed in; the average counts them. */
function viewSubjects(report: FinalReport): SubjView[] {
  const cur = report.current;
  if (!cur) return [];
  return cur.subjects.map((s) => {
    const items: Item[] = [...(s.prev ?? []).map((v) => ({ v, prev: true })), ...s.marks.map((v) => ({ v }))];
    const prevLen = items.length - s.marks.length;
    const mine = manualMarks
      .filter((m) => m.q === cur.index && isSame(m.subject, s.subject))
      .sort((a, b) => a.pos - b.pos || a.iso.localeCompare(b.iso));
    mine.forEach((m, k) => items.splice(prevLen + Math.min(m.pos, s.marks.length) + k, 0, { v: m.value, manual: m.id }));
    const nums = items.map((i) => i.v);
    return { ...s, items, avg: nums.length ? sumOf(nums) / nums.length : 0 };
  });
}

function needDots(s: SubjView): string {
  const need = s.half ? NEED_HALF : NEED_QUARTER;
  const have = s.items.length;
  const dots = "●".repeat(Math.min(have, need)) + "○".repeat(Math.max(0, need - have));
  return `<span class="need-dots${have >= need ? " full" : ""}" title="${have} из ${need}">${dots}</span>`;
}

function markChips(items: Item[]): string {
  if (!items.length) return `<span class="cur-none">нет отметок</span>`;
  return items
    .map((it, i) => {
      const sep = !it.prev && i > 0 && items[i - 1].prev ? `<span class="cur-sep"></span>` : "";
      const cls = `cur-mark ${markLevel(it.v)}${it.prev ? " prev" : ""}${it.manual ? " manual" : ""}`;
      return `${sep}<span class="${cls}"${it.manual ? ` data-manual="${it.manual}"` : ""}>${it.v}</span>`;
    })
    .join("");
}

function renderCurrent(report: FinalReport) {
  const cur = report.current;
  const title = $("current-title");
  const wrap = $("current-wrap");
  $("add-mark").hidden = !cur;
  if (!cur) {
    title.textContent = "";
    wrap.innerHTML = "";
    return;
  }
  title.textContent = `${chapterLabel(cur.index)} — все отметки`;
  const subjects = viewSubjects(report);
  if (subjects.length === 0) {
    wrap.innerHTML = `<p class="empty">В этой четверти пока нет предметов</p>`;
    return;
  }
  wrap.innerHTML = subjects
    .map((s, i) => {
      if (isHidden(s.subject)) return "";
      const own = s.subject in subjectGoals ? goalOf(s.subject) : undefined;
      const tags =
        (s.half ? `<span class="half-tag">полугодие</span>` : "") +
        (own !== undefined ? `<span class="half-tag goal-tag">${own === null ? "без цели" : `цель ${own}`}</span>` : "");
      const has = s.items.length > 0;
      return `<div class="cur-row" data-i="${i}">
        <div class="cur-head">
          <span class="cur-subj">${escapeHtml(shortSubject(s.subject))}${tags}${needDots(s)}</span>
          <span class="cur-avg ${markLevel(has ? s.avg : null)}">${has ? s.avg.toFixed(2) : "—"}</span>
        </div>
        <div class="cur-marks">${markChips(s.items)}${goalHint(s, i)}</div>
      </div>`;
    })
    .join("");
}

// ---------- own marks (only in this app) ----------

const quarterWeeks = new Map<string, ScheduleResponse[]>();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function getWeekData(quarterId: string | null, weekId: string | null): Promise<ScheduleResponse> {
  const cached = weekCache.get(cacheKey(quarterId, weekId));
  if (cached) return cached;
  const res = await invoke<ScheduleResponse>("fetch_schedule", { weekId, quarterId });
  weekCache.set(cacheKey(quarterId, weekId), res);
  if (res.week_id) weekCache.set(cacheKey(res.quarter_id, res.week_id), res);
  return res;
}

/** Every week of a quarter, oldest first (cached; one request at a time). */
async function loadQuarterWeeks(qid: string, onProgress?: (n: number) => void): Promise<ScheduleResponse[]> {
  const have = quarterWeeks.get(qid);
  if (have) return have;
  const landing = await getWeekData(qid, null);
  const all = new Map<string, ScheduleResponse>();
  const put = (r: ScheduleResponse) => all.set(r.week_id ?? `?${all.size}`, r);
  put(landing);
  const thisMonday = mondayOf(todayIso());
  for (const back of [true, false]) {
    let cur = back ? landing.prev_week_id : landing.next_week_id;
    for (let n = 0; cur && n < 25 && !all.has(cur); n++) {
      if (!back && cur > thisMonday) break;
      await sleep(80);
      const r = await getWeekData(qid, cur);
      put(r);
      onProgress?.(all.size);
      cur = back ? r.prev_week_id : r.next_week_id;
    }
  }
  const weeks = [...all.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([, r]) => r);
  quarterWeeks.set(qid, weeks);
  return weeks;
}

const MONTHS_GEN = ["января", "февраля", "марта", "апреля", "мая", "июня", "июля", "августа", "сентября", "октября", "ноября", "декабря"];
const shortDate = (iso: string) => `${Number(iso.slice(8, 10))}.${Number(iso.slice(5, 7))}`;

function saveManual() {
  store.set("manual-marks", manualMarks);
  if (lastReport) renderFinal(lastReport);
}

function valueGrid(picked?: number): string {
  const opts = [10, 9, 8, 7, 6, 5, 4, 3, 2, 1]
    .map((v) => `<button class="goal-opt ${markLevel(v)}${v === picked ? " picked" : ""}" data-url="v${v}">${v}</button>`)
    .join("");
  return `<div class="goal-grid">${opts}</div>`;
}

function startAddMark() {
  const cur = lastReport?.current;
  if (!lastReport || !cur) return toast("Сначала открой итоги");
  const subjects = viewSubjects(lastReport).filter((s) => !isHidden(s.subject));
  openSheet(
    `<div class="sheet-title">Внести отметку</div>
     <p class="sheet-sub">Выбери предмет. Отметка будет только в приложении, на сайт она не попадёт.</p>
     <div class="pick-list">${subjects
       .map((s, i) => `<div class="sheet-item" data-url="${i}">${escapeHtml(shortSubject(s.subject))}</div>`)
       .join("")}</div>`,
    (el) => pickLesson(cur.index, subjects[Number(el.dataset.url)]),
  );
}

async function pickLesson(qi: number, s: SubjView) {
  const qid = quarters[qi]?.id;
  if (!qid) return toast("Четверти ещё не загружены");
  const head = `<div class="sheet-title">${escapeHtml(shortSubject(s.subject))}</div>`;
  openSheet(`${head}<p class="sheet-sub" id="pick-status">Загружаю уроки…</p>`);
  setBusy(true);
  let weeks: ScheduleResponse[];
  try {
    weeks = await loadQuarterWeeks(qid, (n) => {
      const el = document.getElementById("pick-status");
      if (el) el.textContent = `Загружаю уроки… недель: ${n}`;
    });
  } catch (e) {
    closeSheet();
    return handleError(e);
  } finally {
    setBusy(false);
  }
  if (!document.body.classList.contains("sheet-open")) return;
  const today = todayIso();
  const lessons: { iso: string; number: number; label: string }[] = [];
  for (const w of weeks) {
    w.days.forEach((day, di) => {
      const iso = isoOfDay(day, di, w.week_id);
      if (!iso || iso > today) return;
      for (const l of day.lessons) {
        if (l.mark || !isSame(l.subject, s.subject)) continue;
        if (manualMarks.some((m) => m.iso === iso && m.number === l.number && isSame(m.subject, s.subject))) continue;
        const d = `${Number(iso.slice(8, 10))} ${MONTHS_GEN[Number(iso.slice(5, 7)) - 1]}`;
        lessons.push({ iso, number: l.number, label: `${d}, ${day.day_of_week.toLowerCase()}${l.number ? ` · ${l.number} урок` : ""}` });
      }
    });
  }
  lessons.sort((a, b) => b.iso.localeCompare(a.iso) || b.number - a.number);
  if (!lessons.length) {
    openSheet(`${head}<p class="sheet-sub">Нет уроков без отметки, на которые можно поставить свою.</p>`);
    return;
  }
  openSheet(
    `${head}<p class="sheet-sub">Выбери урок</p><div class="pick-list">${lessons
      .map((l, i) => `<div class="sheet-item" data-url="${i}">${escapeHtml(l.label)}</div>`)
      .join("")}</div>`,
    (el) => pickValue(qi, s, weeks, lessons[Number(el.dataset.url)]),
  );
}

function pickValue(
  qi: number,
  s: SubjView,
  weeks: ScheduleResponse[],
  lesson: { iso: string; number: number; label: string },
) {
  openSheet(
    `<div class="sheet-title">${escapeHtml(shortSubject(s.subject))}</div>
     <p class="sheet-sub">${escapeHtml(lesson.label)}</p>${valueGrid()}`,
    (el) => {
      // Position among real marks: by date when the dated list matches the report, else at the end.
      const dated: string[] = [];
      for (const w of weeks) {
        w.days.forEach((day, di) => {
          const iso = isoOfDay(day, di, w.week_id);
          if (!iso) return;
          for (const l of day.lessons) {
            if (l.mark && isSame(l.subject, s.subject)) markNumbers(l.mark).forEach(() => dated.push(iso));
          }
        });
      }
      const pos = dated.length === s.marks.length ? dated.filter((d) => d <= lesson.iso).length : s.marks.length;
      manualMarks.push({
        id: "m" + Date.now().toString(36),
        subject: s.subject,
        iso: lesson.iso,
        number: lesson.number,
        value: Number(el.dataset.url!.slice(1)),
        q: qi,
        pos,
      });
      saveManual();
      closeSheet();
    },
  );
}

function editManual(id: string) {
  const m = manualMarks.find((x) => x.id === id);
  if (!m) return;
  openSheet(
    `<div class="sheet-title">${escapeHtml(shortSubject(m.subject))} · ${shortDate(m.iso)}</div>
     <p class="sheet-sub">Своя отметка: есть только в приложении.</p>${valueGrid(m.value)}
     <button class="goal-off" data-url="del">Удалить отметку</button>`,
    (el) => {
      const k = el.dataset.url!;
      if (k === "del") manualMarks = manualMarks.filter((x) => x.id !== id);
      else m.value = Number(k.slice(1));
      saveManual();
      closeSheet();
    },
  );
}

$("add-mark").addEventListener("click", startAddMark);

/** Table rows with own marks mixed into the not-yet-set cells (and the year forecast). */
function tableRows(report: FinalReport): FinalRow[] {
  const cur = report.current;
  if (!cur || !manualMarks.length) return report.rows;
  const subs = viewSubjects(report);
  return report.rows.map((r) => {
    const s = subs.find((x) => isSame(x.subject, r.subject) || (!!r.full && isSame(x.subject, r.full)));
    if (!s || !s.items.some((i) => i.manual)) return r;
    const col = halvesOf(r)[cur.index >> 1] ? cur.index | 1 : cur.index;
    const cell = r.quarters[col];
    if (cell.value && !cell.computed) return r; // the teacher has set it already
    const nums = s.items.map((i) => i.v);
    const quarters = r.quarters.map((c, i) =>
      i === col ? { ...c, value: s.avg.toFixed(2), num: s.avg, computed: true, predicted: false, count: nums.length, marks: nums } : c,
    );
    let year = r.year;
    if (!(year.value && !year.computed)) {
      const ns = quarters.map((c) => c.num).filter((x): x is number => x !== null);
      if (ns.length) {
        const a = sumOf(ns) / ns.length;
        year = { ...year, value: a.toFixed(2), num: a, computed: true, predicted: false };
      }
    }
    return { ...r, quarters, year };
  });
}

function renderFinal(report: FinalReport) {
  lastReport = report;
  indexAliases(report);
  const rows = tableRows(report);
  renderCurrent(report);
  const wrap = $("final-table-wrap");
  if (rows.length === 0) {
    wrap.innerHTML = `<p class="empty">Итоговых пока нет</p>`;
    return;
  }
  const head = ["1", "2", "3", "4"].map((n) => `<th>${n}</th>`).join("") + "<th>Год</th>";
  const body = rows
    .map((r, i) =>
      isHidden(r.subject) || (!!r.full && isHidden(r.full))
        ? ""
        : `<tr data-row="${i}"><th class="subj">${escapeHtml(shortSubject(r.subject))}</th>${rowCells(
          r,
          i,
        )}${cellHtml(r.year, i, 4)}</tr>`,
    )
    .join("");
  wrap.innerHTML = `<table class="final-table"><thead><tr><th class="subj">Предмет</th>${head}</tr></thead><tbody>${body}</tbody></table>`;
}

onLongPress(
  $("final-table-wrap"),
  (tr) => {
    const r = lastReport?.rows[Number(tr.dataset.row)];
    if (!r) return;
    openSheet(
      `<div class="sheet-title">${escapeHtml(shortSubject(r.subject))}</div>
       <button class="set-btn" data-url="hide">Скрыть предмет</button>
       <p class="sheet-sub">Скрытые предметы можно вернуть в настройках.</p>`,
      () => {
        closeSheet();
        hiddenSubjects.push(r.subject);
        store.set("hidden-subjects", hiddenSubjects);
        if (lastReport) renderFinal(lastReport);
        toast(`«${shortSubject(r.subject)}» скрыт`);
      },
    );
  },
  "tr[data-row]",
);

$("final-table-wrap").addEventListener("click", (e) => {
  const chip = (e.target as HTMLElement).closest<HTMLElement>(".final-chip");
  if (!chip || !lastReport) return;
  const row = tableRows(lastReport)[Number(chip.dataset.row)];
  const col = Number(chip.dataset.col);
  const cell = col === 4 ? row.year : row.quarters[col];
  const title = `${escapeHtml(row.full ?? row.subject)} · ${periodLabel(row, col)}`;
  const chips = cell.marks.length
    ? `<div class="sheet-marks">${cell.marks.map((m) => `<span class="lesson-mark inline ${markLevel(m)}">${m}</span>`).join("")}</div>`
    : "";
  let detail: string;
  if (cell.predicted) {
    detail = `<p class="sheet-sub">Прогноз schools.by: <b>${escapeHtml(cell.value ?? "")}</b>. Учитель ещё не выставил.</p>${chips}`;
  } else if (cell.marks.length) {
    detail = `${chips}<p class="sheet-sub">${cell.count} отм. · среднее ${cell.value}</p>`;
  } else if (cell.computed) {
    detail = `<p class="sheet-sub">Среднее по ${col === 4 && halvesOf(row).some(Boolean) ? (halvesOf(row).every(Boolean) ? "полугодиям" : "четвертям и полугодиям") : "четвертям"}: ${cell.value}</p>`;
  } else {
    detail = `<p class="sheet-sub">Итоговая отметка: ${cell.value}</p>`;
  }
  openSheet(`<div class="sheet-title">${title}</div>${detail}`);
});

const FINAL_TTL = 5 * 60_000;
let lastFinalAt = store.get<number>("final-at") ?? 0;

async function showFinal(force = false) {
  setView({ kind: "final" });
  if (lastReport) renderFinal(lastReport);
  if (!force && lastReport && Date.now() - lastFinalAt < FINAL_TTL) return;
  if (finalLoading) return;
  finalLoading = true;
  setBusy(true);
  $<HTMLButtonElement>("final-reload").disabled = true;
  $("final-status").textContent = force ? "Пересчитываю всё заново…" : lastReport ? "Обновляю…" : "Загружаю итоги…";
  try {
    const report = await invoke<FinalReport>("fetch_final", { force });
    store.set("last-final", report);
    lastFinalAt = Date.now();
    store.set("final-at", lastFinalAt);
    renderFinal(report);
    $("final-status").textContent = "";
  } catch (e) {
    $("final-status").textContent = "";
    handleError(e);
  } finally {
    finalLoading = false;
    setBusy(false);
    $<HTMLButtonElement>("final-reload").disabled = false;
  }
}

$("final-reload").addEventListener("click", () => showFinal(true));

listen<{ quarter: number; weeks: number; label: string }>("final-progress", (e) => {
  if (view.kind !== "final") return;
  const { quarter, weeks, label } = e.payload;
  $("final-status").textContent = `Собираю отметки · ${chapterLabel(quarter)} · неделя ${weeks}${label ? ` (${label})` : ""}`;
});

// ---------- self-update ----------

interface UpdateInfo {
  version: string;
  notes: string;
  url: string;
  size: number;
  sha256: string;
}

let update: UpdateInfo | null = store.get<UpdateInfo>("update-info") ?? null;
let updating = false;
// One unauthenticated GitHub request; their limit is 60/hour, so every 30 min is safe.
const UPDATE_CHECK_EVERY = 10 * 60_000;
/** On (re)open: check a few seconds in, unless we just did. */
const UPDATE_REOPEN_GAP = 60_000;

/** Minimal Markdown for release notes: headings, lists, **bold**, `code`, [links](…), bare URLs. */
function markdown(src: string): string {
  const inline = (t: string) =>
    escapeHtml(t)
      .replace(/`([^`]+)`/g, "<code>$1</code>")
      .replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>")
      .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" class="hw-link">$1</a>')
      .replace(/(^|[\s(])(https?:\/\/[^\s<)]+)/g, '$1<a href="$2" class="hw-link">$2</a>');
  const out: string[] = [];
  let list = false;
  for (const raw of src.replace(/\r/g, "").split("\n")) {
    const line = raw.trim();
    const li = line.match(/^[-*]\s+(.*)/);
    if (list && !li) {
      out.push("</ul>");
      list = false;
    }
    if (!line) continue;
    const h = line.match(/^#{1,6}\s+(.*)/);
    if (h) out.push(`<h4>${inline(h[1])}</h4>`);
    else if (li) {
      if (!list) out.push("<ul>");
      list = true;
      out.push(`<li>${inline(li[1])}</li>`);
    } else out.push(`<p>${inline(line)}</p>`);
  }
  if (list) out.push("</ul>");
  return out.join("");
}

function renderBanner(progress?: number) {
  const banner = $("update-banner");
  banner.hidden = !update;
  if (!update) return;
  const downloading = progress !== undefined;
  banner.classList.toggle("loading", downloading);
  banner.style.setProperty("--p", `${progress ?? 0}%`);
  banner.innerHTML = downloading
    ? `<span class="ub-text">Скачиваю обновление${progress ? ` · ${progress}%` : "…"}</span>`
    : `<span class="ub-dot"></span><span class="ub-text">Доступна версия ${escapeHtml(update.version)}</span><span class="ub-go">Что нового</span>`;
}

async function checkUpdate(manual = false, gap = UPDATE_CHECK_EVERY) {
  const last = store.get<number>("update-check") ?? 0;
  if (!manual && Date.now() - last < gap) return renderBanner();
  try {
    update = await invoke<UpdateInfo | null>("check_update");
    store.set("update-check", Date.now());
    store.set("update-info", update);
  } catch (e) {
    if (manual) toast("Не удалось проверить обновления");
    console.error("update", e);
    return;
  }
  if (!updating) renderBanner();
  if (!update && manual) toast("Установлена последняя версия");
}

function showUpdate() {
  if (!update || updating) return;
  const u = update;
  const size = u.size ? ` · ${(u.size / 1048576).toFixed(1)} МБ` : "";
  openSheet(
    `<div class="sheet-title">Версия ${escapeHtml(u.version)}</div>
     <p class="sheet-sub">Сейчас ${escapeHtml(appVersion)}${size}</p>
     ${u.notes ? `<div class="update-notes">${markdown(u.notes)}</div>` : ""}
     <button class="update-go" data-url="go">Обновить</button>`,
    () => {
      closeSheet();
      installUpdate(u);
    },
  );
}

async function installUpdate(u: UpdateInfo) {
  if (updating) return;
  updating = true;
  setBusy(true);
  renderBanner(0);
  try {
    await invoke("install_update", { url: u.url, sha256: u.sha256 });
  } catch (e) {
    if (String(e).includes("UPDATE_VERIFY")) toast("Обновление не прошло проверку подлинности и не установлено");
    else handleError(e);
  } finally {
    updating = false;
    setBusy(false);
    renderBanner();
  }
}

listen<number>("update-progress", (e) => {
  if (updating) renderBanner(e.payload);
});
$("update-banner").addEventListener("click", showUpdate);
// The WebView survives in the background, so startApp() alone would check only once per cold start.
let reopenTimer = 0;
document.addEventListener("visibilitychange", () => {
  clearTimeout(reopenTimer);
  if (document.visibilityState === "visible") {
    reopenTimer = window.setTimeout(() => checkUpdate(false, UPDATE_REOPEN_GAP), 3000);
    setTimeout(scheduleNotify, 10_000);
  }
});
setInterval(() => {
  if (document.visibilityState === "visible") checkUpdate();
}, UPDATE_CHECK_EVERY);

let appVersion = "";
invoke<string>("app_version")
  .then((v) => {
    appVersion = v;
    // Just updated: the cached "new version" is the one running now.
    if (store.get<string>("update-for") !== v) {
      store.set("update-for", v);
      store.set("update-check", 0);
      store.set("update-info", null);
      update = null;
      renderBanner();
    }
  })
  .catch(() => {});

// ---------- settings ----------

function repaintMarks() {
  if (shownDays) renderSchedule(shownDays, false);
  if (lastReport) renderFinal(lastReport);
}

function colorGrid(): string {
  return Array.from({ length: 10 }, (_, i) => i + 1)
    .map((m) => `<button class="color-opt mark-${colorOf(m)}" data-url="m${m}">${m}</button>`)
    .join("");
}

function themeRows(): string {
  return allThemes()
    .map((t) => {
      const base = t.scheme === "light" ? LIGHT_BASE : DARK_BASE;
      const dots = ["--background", "--card", "--accent", "--green-fg"]
        .map((k) => `<i style="background:${t.vars[k] ?? base[k]}"></i>`)
        .join("");
      const del = t.builtin ? "" : `<button class="theme-del" data-url="td:${t.id}" aria-label="Удалить">✕</button>`;
      return `<div class="theme-row${t.id === themeId ? " picked" : ""}" data-url="t:${t.id}">
        <span class="theme-dots">${dots}</span><span class="theme-name">${escapeHtml(t.name)}</span>${del}</div>`;
    })
    .join("");
}

let openAcc = new Set<string>();
function accSection(id: string, title: string, body: string): string {
  const open = openAcc.has(id);
  return `<div class="acc">
    <button class="acc-head" data-url="acc:${id}" aria-expanded="${open}"><span>${title}</span><svg class="acc-chev" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9l6 6 6-6"/></svg></button>
    <div class="acc-body"${open ? "" : " hidden"}>${body}</div>
  </div>`;
}

function showSettings(keepScroll = false) {
  const top = $("sheet").scrollTop;
  const hidden = hiddenSubjects
    .map(
      (n, i) =>
        `<div class="hidden-row"><span>${escapeHtml(shortSubject(n))}</span><button class="set-btn" data-url="unhide:${i}">Вернуть</button></div>`,
    )
    .join("");
  const appearance = `<div class="det-label">Темы</div>${themeRows()}
       <button class="set-btn" data-url="theme-new" style="margin-top:8px">＋ Своя тема</button>
       <div class="det-label" style="margin-top:12px">Цвета отметок</div>
       <p class="sheet-sub">Нажми на отметку, чтобы сменить цвет</p>
       <div class="color-grid">${colorGrid()}</div>
       <button class="set-btn" data-url="reset">Сбросить цвета</button>`;
  const schedule = `<div class="set-switch"><span>Прокручивать к текущему уроку</span>
         <button class="set-btn${autoscroll ? " on" : ""}" data-url="autoscroll">${autoscroll ? "Вкл" : "Выкл"}</button></div>`;
  const notifications = `<div class="set-switch"><span>Сводка на завтра</span>
         <button class="set-btn${notifyCfg.on ? " on" : ""}" data-url="nt-on">${notifyCfg.on ? "Вкл" : "Выкл"}</button></div>
       ${
         notifyCfg.on
           ? `<div class="set-switch" style="margin-top:8px"><span>Во сколько</span><input class="time-input" type="time" id="nt-time" value="${notifyCfg.time}" /></div>
       <div class="set-switch" style="margin-top:8px"><span>Домашнее задание</span>
         <button class="set-btn${notifyCfg.hw ? " on" : ""}" data-url="nt-hw">${notifyCfg.hw ? "Да" : "Нет"}</button></div>
       <div class="set-switch" style="margin-top:8px"><span>Контрольные и заметки</span>
         <button class="set-btn${notifyCfg.notes ? " on" : ""}" data-url="nt-notes">${notifyCfg.notes ? "Да" : "Нет"}</button></div>
       <button class="set-btn" data-url="nt-test" style="margin-top:8px">Проверить уведомление</button>
       ${ntDiag ? `<p class="sheet-sub">${escapeHtml(ntDiag)}</p>` : ""}
       ${native() && !native()!.canExact() ? `<p class="sheet-sub manual-warn">Без точных будильников уведомление может опоздать.</p><button class="set-btn" data-url="nt-exact" style="margin-top:8px">Разрешить точное время</button>` : ""}
       ${native() ? `<button class="set-btn" data-url="nt-battery" style="margin-top:8px">Не ограничивать батарею</button>` : ""}
       ${(native() && !native()!.canNotify()) || (isIOS && !iosCanNotify) ? `<p class="sheet-sub manual-warn">Уведомления для приложения запрещены в системе.</p><button class="set-btn" data-url="nt-perm" style="margin-top:8px">Разрешить в настройках телефона</button>` : ""}
       <p class="sheet-sub">Сводка готовится, когда открываешь приложение, и приходит в выбранное время по времени телефона.</p>`
           : ""
       }`;
  const haptics = `<div class="set-switch"><span>Отклик на нажатия</span>
         <button class="set-btn${hapticLevel ? " on" : ""}" data-url="haptic">${["Выкл", "Мягкая", "Сильная"][hapticLevel]}</button></div>`;
  const hiddenSec = hidden ? `<div class="det-label">Скрытые предметы</div>${hidden}` : "";
  const updates = `<button class="set-btn" data-url="update" id="set-update">Проверить обновления</button>
       <button class="set-btn" data-url="feature" style="margin-top:8px">Запросить фичу</button>
`;
  openSheet(
    `<div class="sheet-title">Настройки</div>
     ${accSection("appearance", "Внешний вид", appearance)}
     ${accSection("schedule", "Расписание", schedule)}
     ${accSection("notifications", "Уведомления", notifications)}
     ${accSection("haptics", "Вибрация", haptics)}
     ${hidden ? accSection("hidden", "Скрытые предметы", hiddenSec) : ""}
     ${accSection("updates", "Обновления", updates)}
     <p class="set-version">schools.bye${appVersion ? ` · версия ${escapeHtml(appVersion)}` : ""}</p>`,
    async (el) => {
      const key = el.dataset.url!;
      if (key.startsWith("acc:")) {
        const id = key.slice(4);
        if (openAcc.has(id)) openAcc.delete(id); else openAcc.add(id);
        return showSettings(true);
      }
      if (key === "update") {
        const b = el as HTMLButtonElement;
        b.disabled = true;
        b.textContent = "Проверяю…";
        await checkUpdate(true);
        b.disabled = false;
        b.textContent = "Проверить обновления";
        if (update) showUpdate();
        return;
      }
      if (key === "debug") return showDebug();
      if (key === "haptic") {
        hapticLevel = (hapticLevel + 2) % 3;
        store.set("haptic", hapticLevel);
        haptic();
        return showSettings(true);
      }
      if (key === "nt-test") {
        if (native()) {
          native()!.askNotifications();
          ntDiag = native()!.testNotify("Проверка", "Если ты это видишь, уведомления работают");
        } else if (isIOS) {
          ntDiag = await invoke<string>("ios_test_notify", {
            title: "Проверка",
            text: "Если ты это видишь, уведомления работают",
          }).catch((e) => String(e));
          iosCanNotify = await invoke<boolean>("ios_can_notify").catch(() => iosCanNotify);
        }
        return showSettings(true);
      }
      if (key === "nt-exact") return native()?.openExactSettings();
      if (key === "nt-battery") return native()?.openBatterySettings();
      if (key === "nt-perm") {
        if (native()) native()!.openNotificationSettings();
        else if (isIOS) void invoke("ios_open_notification_settings").catch(() => {});
        return;
      }
      if (key.startsWith("nt-")) {
        if (key === "nt-on") {
          notifyCfg.on = !notifyCfg.on;
          if (notifyCfg.on) {
            if (native()) native()!.askNotifications();
            else if (isIOS) {
              iosCanNotify = await invoke<boolean>("ios_ask_notifications").catch(() => false);
            }
          }
        } else if (key === "nt-hw") notifyCfg.hw = !notifyCfg.hw;
        else if (key === "nt-notes") notifyCfg.notes = !notifyCfg.notes;
        store.set("notify", notifyCfg);
        scheduleNotify();
        return showSettings(true);
      }
      if (key === "feature") return void openUrl("https://github.com/Kingifix/schools-bye/issues/new/choose");
      if (key.startsWith("td:")) {
        const id = key.slice(3);
        customThemes = customThemes.filter((t) => t.id !== id);
        store.set("themes", customThemes);
        if (themeId === id) selectTheme("default");
        return showSettings(true);
      }
      if (key.startsWith("t:")) {
        selectTheme(key.slice(2));
        return showSettings(true);
      }
      if (key === "theme-new") return openThemeEditor();
      if (key === "autoscroll") {
        autoscroll = !autoscroll;
        store.set("autoscroll", autoscroll);
        return showSettings(true);
      }
      if (key.startsWith("unhide:")) {
        hiddenSubjects.splice(Number(key.slice(7)), 1);
        store.set("hidden-subjects", hiddenSubjects);
        if (lastReport) renderFinal(lastReport);
        return showSettings(true);
      }
      if (key === "reset") markColors = {};
      else {
        const m = Number(key.slice(1));
        const next = MARK_COLORS[(MARK_COLORS.indexOf(colorOf(m)) + 1) % MARK_COLORS.length];
        if (next === defaultColor(m)) delete markColors[m];
        else markColors[m] = next;
      }
      store.set("mark-colors", markColors);
      $("sheet").querySelector(".color-grid")!.innerHTML = colorGrid();
      repaintMarks();
    },
  );
  if (keepScroll) $("sheet").scrollTop = top;
}

// ---------- daily summary (local notifications) ----------

interface NotifyCfg {
  on: boolean;
  time: string;
  hw: boolean;
  notes: boolean;
}
let notifyCfg: NotifyCfg = store.get<NotifyCfg>("notify") ?? { on: false, time: "18:00", hw: true, notes: true };
let notifyTimer = 0;
let ntDiag = "";

/** Plans the next 8 days of notifications from the weeks we know (this one and the next). */
function scheduleNotify() {
  clearTimeout(notifyTimer);
  notifyTimer = window.setTimeout(buildNotifications, 600);
}

async function buildNotifications() {
  const n = native();
  if (!n && !isIOS) return;
  if (!notifyCfg.on || (!notifyCfg.hw && !notifyCfg.notes)) {
    if (n) n.cancelAll();
    else void invoke("ios_cancel_notify").catch(() => {});
    return;
  }
  try {
    const land = await getWeekData(null, null);
    const weeks = [land];
    if (land.next_week_id) weeks.push(await getWeekData(land.quarter_id, land.next_week_id));
    interface SchoolDay {
      iso: string;
      name: string;
      hw: string[];
      notes: string[];
    }
    const days: SchoolDay[] = [];
    const clip = (t: string) => (t.length > 90 ? t.slice(0, 88) + "…" : t);
    for (const w of weeks) {
      const det = notifyCfg.notes && w.week_id ? await loadDetails(w.week_id) : null;
      w.days.forEach((day, di) => {
        const iso = isoOfDay(day, di, w.week_id);
        if (!iso || !day.lessons.length) return;
        const hw: string[] = [];
        const notes: string[] = [];
        for (const l of day.lessons) {
          if (l.homework) hw.push(`${shortSubject(l.subject)}: ${clip(l.homework)}`);
          const note = det ? findLessonDetails(det, di, day, l)?.sections.find((s) => s.key === "note") : null;
          if (note) notes.push(`${shortSubject(l.subject)}: ${noteLabel(note)}`);
        }
        days.push({ iso, name: day.day_of_week, hw, notes });
      });
    }
    days.sort((a, b) => a.iso.localeCompare(b.iso));
    const [hh, mm] = notifyCfg.time.split(":").map(Number);
    const out: { at: number; title: string; text: string }[] = [];
    for (let k = 0; k < 8; k++) {
      const d = new Date();
      d.setDate(d.getDate() + k);
      d.setHours(hh, mm, 0, 0);
      if (d.getTime() <= Date.now() + 30_000) continue;
      const diso = `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
      const target = days.find((x) => x.iso > diso);
      if (!target) continue;
      const parts: string[] = [];
      if (notifyCfg.hw) parts.push(target.hw.length ? "Д/з:\n" + target.hw.join("\n") : "Д/з нет");
      if (notifyCfg.notes && target.notes.length) parts.push("Важно:\n" + target.notes.join("\n"));
      const when = target.iso === isoAddDays(diso, 1) ? "Завтра" : target.name;
      const date = `${Number(target.iso.slice(8, 10))} ${MONTHS_GEN[Number(target.iso.slice(5, 7)) - 1]}`;
      out.push({ at: d.getTime(), title: `${when}, ${date}`, text: parts.join("\n\n") });
    }
    if (n) n.schedule(JSON.stringify(out));
    else if (isIOS) void invoke("ios_schedule_notify", { items: out }).catch(() => {});
  } catch (e) {
    console.error("notify", e);
  }
}

async function showDebug() {
  openSheet(`<div class="sheet-title">Данные API</div><p class="sheet-sub">Загружаю…</p>`);
  let text: string;
  try {
    text = await invoke<string>("debug_api");
  } catch (e) {
    closeSheet();
    return handleError(e);
  }
  openSheet(
    `<div class="sheet-title">Данные API</div>
     <p class="sheet-sub">Один урок как отдаёт сервер (там может быть твоё д/з). Скопируй и пришли разработчику.</p>
     <pre class="debug-pre">${escapeHtml(text)}</pre>
     <button class="set-btn" data-url="copy" style="margin-top:8px">Скопировать</button>`,
    () => {
      navigator.clipboard?.writeText(text).then(() => toast("Скопировано"), () => toast("Не удалось скопировать"));
    },
  );
}

// ---------- theme editor ----------

let draftActive = false;
let draftBuild: (() => Omit<Theme, "id">) | null = null;
const FIELD_DEFS: [string, string][] = [
  ["--background", "Фон"],
  ["--card", "Карточки"],
  ["--foreground", "Текст"],
  ["--muted-foreground", "Второй текст"],
  ["--accent", "Акцент"],
  ["--red-fg", "Оценки: красные"],
  ["--yellow-fg", "Оценки: жёлтые"],
  ["--green-fg", "Оценки: зелёные"],
];

/** Main colors -> a full theme (backgrounds of marks and borders are derived). */
function themeFromFields(name: string, scheme: "dark" | "light", f: Record<string, string>): Omit<Theme, "id"> {
  const fg = f["--foreground"];
  const mix = (c: string, pct: number) => `color-mix(in srgb, ${c} ${pct}%, transparent)`;
  return {
    name,
    scheme,
    vars: {
      "--background": f["--background"],
      "--card": f["--card"],
      "--foreground": fg,
      "--card-2": `color-mix(in srgb, ${fg} 10%, ${f["--card"]})`,
      "--muted-foreground": f["--muted-foreground"],
      "--border": mix(fg, 12),
      "--accent": f["--accent"],
      "--red-fg": f["--red-fg"],
      "--red-bg": mix(f["--red-fg"], 18),
      "--yellow-fg": f["--yellow-fg"],
      "--yellow-bg": mix(f["--yellow-fg"], 18),
      "--green-fg": f["--green-fg"],
      "--green-bg": mix(f["--green-fg"], 18),
      "--danger": f["--red-fg"],
      "--thumb": mix(fg, 30),
      "--day-marker": mix(fg, 80),
    },
  };
}

function addTheme(t: Omit<Theme, "id">) {
  if (customThemes.length >= 20) return toast("Слишком много своих тем, удали ненужные");
  const id = "c" + Date.now().toString(36);
  customThemes.push({ ...t, id });
  store.set("themes", customThemes);
  draftActive = false;
  draftBuild = null;
  selectTheme(id);
  closeSheet();
  toast(`Тема «${t.name}» включена`);
}

function importThemeJson(text: string) {
  let raw: unknown;
  try {
    raw = JSON.parse(text.replace(/^\s*```(?:json)?|```\s*$/g, "").trim());
  } catch {
    return toast("Это не JSON");
  }
  const t = sanitizeTheme(raw);
  if (!t) return toast("Нужны name и vars хотя бы с одним цветом");
  addTheme(t);
}

function openThemeEditor() {
  const cur = currentTheme();
  let scheme: "dark" | "light" = cur.scheme;
  const base = () => (scheme === "light" ? LIGHT_BASE : DARK_BASE);
  const fields = FIELD_DEFS.map(
    ([k, label]) =>
      `<label class="theme-field"><span>${label}</span><input type="color" data-k="${k}" value="${toHex(cur.vars[k] ?? base()[k])}" /></label>`,
  ).join("");
  const read = () => {
    const f: Record<string, string> = {};
    $("sheet").querySelectorAll<HTMLInputElement>('input[type="color"]').forEach((i) => (f[i.dataset.k!] = i.value));
    return f;
  };
  const build = () => themeFromFields($<HTMLInputElement>("te-name").value.trim() || "Моя тема", scheme, read());
  openSheet(
    `<div class="sheet-title">Новая тема</div>
     <div class="theme-editor">
       <input type="text" id="te-name" placeholder="Название" maxlength="30" value="Моя тема" />
       <div class="seg">
         <button class="set-btn${scheme === "dark" ? " on" : ""}" data-url="te-dark">Тёмная</button>
         <button class="set-btn${scheme === "light" ? " on" : ""}" data-url="te-light">Светлая</button>
       </div>
       <div class="theme-fields">${fields}</div>
       <button class="set-btn" data-url="te-save">Сохранить тему</button>
       <div class="det-label" style="margin-top:18px">Или вставь JSON</div>
       <p class="sheet-sub">Можно попросить нейросеть сделать тему — подсказка по формату по ссылке ниже.</p>
       <textarea id="te-json" placeholder='{"name":"Моя","vars":{"--background":"#101820"}}'></textarea>
       <button class="set-btn" data-url="te-json">Добавить из JSON</button>
       <button class="set-btn" data-url="te-help" style="margin-top:8px">Как составить тему (GitHub)</button>
     </div>`,
    (el) => {
      const k = el.dataset.url!;
      if (k === "te-dark" || k === "te-light") {
        scheme = k === "te-light" ? "light" : "dark";
        $("sheet").querySelectorAll<HTMLElement>(".seg .set-btn").forEach((b) => b.classList.toggle("on", b === el));
        $("sheet").querySelectorAll<HTMLInputElement>('input[type="color"]').forEach((i) => (i.value = toHex(base()[i.dataset.k!])));
        draftActive = true;
        applyTheme(build());
      } else if (k === "te-save") addTheme(build());
      else if (k === "te-json") importThemeJson($<HTMLTextAreaElement>("te-json").value);
      else if (k === "te-help") openUrl("https://github.com/Kingifix/schools-bye/blob/main/docs/THEMES.md");
    },
  );
  draftBuild = build;
}

$("sheet").addEventListener("change", (e) => {
  const t = e.target as HTMLInputElement;
  if (t.id === "nt-time" && /^\d{2}:\d{2}$/.test(t.value)) {
    notifyCfg.time = t.value;
    store.set("notify", notifyCfg);
    scheduleNotify();
  }
});

$("sheet").addEventListener("input", (e) => {
  const t = e.target as HTMLElement;
  if (draftBuild && t.closest(".theme-editor") && (t as HTMLInputElement).type === "color") {
    draftActive = true;
    applyTheme(draftBuild());
  }
});

$("settings-btn").addEventListener("click", () => showSettings());

// ---------- chronology ----------

interface ChronoItem {
  q: string | null;
  w: string;
  dom: number;
  subject: string;
  value: string;
}
const chronoItems: ChronoItem[] = [];
let chronoFirst = true;
let chronoNextWeek: { q: string; w: string } | null = null;
let chronoQuartersLeft: Quarter[] = [];
let chronoDone = false;
let chronoLoading = false;
let chronoFailed = false;
let chronoIO: IntersectionObserver | null = null;

function resetChrono() {
  chronoItems.length = 0;
  chronoFirst = true;
  chronoNextWeek = null;
  chronoQuartersLeft = [];
  chronoDone = false;
  chronoLoading = false;
  chronoFailed = false;
  $("chrono-list").innerHTML = "";
  $("chrono-status").textContent = "";
}

/** One week, newest day first; only days with marks. */
function chronoWeekHtml(res: ScheduleResponse): string {
  const wid = res.week_id;
  if (!wid) return "";
  const row = (subject: string, value: string, level: string, extra: string, dom: number) => {
    const k = chronoItems.push({ q: res.quarter_id, w: wid, dom, subject, value }) - 1;
    return `<div class="chrono-mark" data-i="${k}"><div class="new-mark-info"><div class="new-mark-subj">${escapeHtml(
      shortSubject(subject),
    )}</div></div><div class="lesson-mark ${level}${extra}">${escapeHtml(value)}</div></div>`;
  };
  let html = "";
  for (let di = res.days.length - 1; di >= 0; di--) {
    const day = res.days[di];
    const iso = isoOfDay(day, di, wid);
    const dom = Number(day.date.match(/\d{1,2}/)?.[0] ?? iso?.slice(8, 10));
    const rows: string[] = [];
    for (const l of [...day.lessons].reverse()) {
      if (l.mark) rows.push(row(l.subject, l.mark, levelOfMark(l.mark), "", dom));
    }
    for (const m of manualMarks.filter((x) => x.iso === iso)) {
      rows.push(row(m.subject, String(m.value), markLevel(m.value), " manual", dom));
    }
    if (rows.length) {
      html += `<div class="chrono-day">${escapeHtml(day.date ? `${day.date}, ${day.day_of_week}` : day.day_of_week)}</div>${rows.join("")}`;
    }
  }
  return html ? `<div class="chrono-week">Неделя ${weekRange(wid)}</div>${html}` : "";
}

/** Loads older weeks until something with marks is drawn (or the history ends). */
async function chronoMore() {
  if (chronoLoading || chronoDone) return;
  chronoLoading = true;
  chronoFailed = false;
  setBusy(true);
  $("chrono-status").textContent = "Загружаю…";
  try {
    let html = "";
    while (!html && !chronoDone) {
      if (chronoFirst) {
        const res = await getWeekData(null, null);
        chronoFirst = false;
        const qi = quarters.findIndex((q) => q.id === res.quarter_id);
        chronoQuartersLeft = qi > 0 ? quarters.slice(0, qi).reverse() : [];
        chronoNextWeek = res.prev_week_id && res.quarter_id ? { q: res.quarter_id, w: res.prev_week_id } : null;
        html = chronoWeekHtml(res);
      } else if (chronoNextWeek) {
        const { q, w } = chronoNextWeek;
        const res = await getWeekData(q, w);
        chronoNextWeek = res.prev_week_id ? { q, w: res.prev_week_id } : null;
        html = chronoWeekHtml(res);
      } else if (chronoQuartersLeft.length) {
        const weeks = await loadQuarterWeeks(chronoQuartersLeft.shift()!.id);
        html = [...weeks].reverse().map(chronoWeekHtml).join("");
      } else {
        chronoDone = true;
      }
    }
    if (html) $("chrono-list").insertAdjacentHTML("beforeend", html);
    $("chrono-status").textContent = chronoDone ? (chronoItems.length ? "Это все отметки" : "Отметок пока нет") : "";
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
          // Still in view after loading (short page): look again.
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

function showChrono() {
  setView({ kind: "chrono" });
  armChrono();
}

$("chrono-btn").addEventListener("click", showChrono);
$("chrono-status").addEventListener("click", () => {
  if (chronoFailed) chronoMore();
});
$("chrono-list").addEventListener("click", (e) => {
  const row = (e.target as HTMLElement).closest<HTMLElement>(".chrono-mark");
  const it = row && chronoItems[Number(row.dataset.i)];
  if (it) jumpToDay(it.q, it.w, it.dom, it.subject, it.value);
});

// ---------- scroll indicator ----------

{
  const thumb = $("scroll-thumb");
  let hideTimer = 0;
  const paint = () => {
    const doc = document.documentElement;
    const vh = window.innerHeight;
    const max = doc.scrollHeight - vh;
    if (max <= 4 || document.body.classList.contains("sheet-open")) return;
    const top = $("app-header").offsetHeight + 6;
    const track = vh - top - 6;
    const h = Math.max(36, (track * vh) / doc.scrollHeight);
    thumb.style.height = `${h}px`;
    thumb.style.transform = `translateY(${top + ((track - h) * window.scrollY) / max}px)`;
    thumb.classList.add("show");
    clearTimeout(hideTimer);
    hideTimer = window.setTimeout(() => thumb.classList.remove("show"), 900);
  };
  window.addEventListener("scroll", paint, { passive: true });
}

// ---------- auth ----------

function showLogin(message = "") {
  $("login-error").textContent = message;
  $("login-modal").classList.remove("hidden");
}

$("login-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const user = $<HTMLInputElement>("login-username");
  const pass = $<HTMLInputElement>("login-password");
  const btn = $<HTMLButtonElement>("login-submit");
  $("login-error").textContent = "";
  btn.disabled = true;
  try {
    await invoke("login", { username: user.value, password: pass.value });
    pass.value = "";
    details.clear();
    detailsReady.clear();
    apiTokenMissing = false;
    lastMarksCheck = 0;
    $("login-modal").classList.add("hidden");
    startApp();
  } catch (err) {
    const msg = String(err);
    $("login-error").textContent = msg.includes("NETWORK") ? "Нет связи с schools.by" : "Неверный логин или пароль";
  } finally {
    btn.disabled = false;
  }
});

$("logout-btn").addEventListener("click", async () => {
  if (!confirm("Вы точно хотите выйти?")) return;
  await invoke("logout");
  store.clear();
  // Device preferences, not account data.
  store.set("mark-colors", markColors);
  store.set("theme", themeId);
  store.set("themes", customThemes);
  store.set("autoscroll", autoscroll);
  native()?.cancelAll();
  notifyCfg = { ...notifyCfg, on: false };
  store.set("notify", notifyCfg);
  store.set("haptic", hapticLevel);
  manualMarks = [];
  hiddenSubjects = [];
  quarterWeeks.clear();
  resetChrono();
  weekCache.clear();
  details.clear();
  detailsReady.clear();
  newMarks = [];
  $("marks-btn").classList.remove("show");
  quarters = [];
  lastReport = null;
  $("schedule").innerHTML = "";
  $("final-table-wrap").innerHTML = "";
  showLogin();
});

function startApp() {
  setView({ kind: "chapter", index: -1 });
  const last = store.get<ScheduleResponse>("last-week");
  if (last) weekCache.set(cacheKey(null, null), last);
  fetchWeek(null, null, { scrollToToday: true });
  // After the first page is in: one request to GitHub, not to schools.by.
  renderBanner();
  setTimeout(() => checkUpdate(false, UPDATE_REOPEN_GAP), 3000);
  setTimeout(scheduleNotify, 8000);
}

window.addEventListener("DOMContentLoaded", async () => {
  renderMenu();
  renderGoalButton();
  let restored = false;
  try {
    restored = await invoke<boolean>("restore_session");
  } catch (e) {
    console.error(e);
  }
  if (restored) startApp();
  else showLogin();
});
