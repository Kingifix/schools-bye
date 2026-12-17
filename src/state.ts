import { invoke } from "@tauri-apps/api/core";
import { loadOfflineWeeks, saveOfflineWeek, store } from "./store";
import type { Quarter, ScheduleResponse, View } from "./types";
import { $, handleError, mondayOf, sleep, todayIso } from "./utils";

export let quarters: Quarter[] = store.get<Quarter[]>("quarters") ?? [];
export let view: View = { kind: "chapter", index: -1 };
export let currentQuarterId: string | null = null;
export let currentWeekId: string | null = null;
export let currentIsLanding = true;

export const weekCache = new Map<string, ScheduleResponse>();
export const quarterWeeks = new Map<string, ScheduleResponse[]>();
export const cacheKey = (q: string | null, w: string | null) => `${q ?? "-"}|${w ?? "landing"}`;

export function setCurrentLocation(q: string | null, w: string | null, isLanding: boolean) {
  currentQuarterId = q;
  currentWeekId = w;
  currentIsLanding = isLanding;
}

export function resetNavState() {
  quarters = [];
  currentQuarterId = null;
  currentWeekId = null;
  currentIsLanding = true;
  weekCache.clear();
  quarterWeeks.clear();
}

export function hydrateOfflineCache() {
  for (const entry of loadOfflineWeeks()) {
    weekCache.set(entry.key, entry.res);
    if (entry.res.week_id) {
      weekCache.set(cacheKey(entry.res.quarter_id, entry.res.week_id), entry.res);
    }
  }
  const legacy = store.get<ScheduleResponse>("last-week");
  if (legacy && !weekCache.has(cacheKey(null, null))) {
    weekCache.set(cacheKey(null, null), legacy);
  }
}

export function chapterLabel(i: number) {
  return `${i + 1} четверть`;
}

export function renderMenu() {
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
    `<button class="menu-item menu-sep${view.kind === "chrono" ? " active" : ""}" data-chrono="1"><span>Хронология</span></button>`,
  );
  items.push(
    `<button class="menu-item${view.kind === "final" ? " active" : ""}" data-final="1"><span>Итоги</span></button>`,
  );
  menu.innerHTML = items.join("");
  $("view-label").textContent =
    view.kind === "final"
      ? "Итоги"
      : view.kind === "chrono"
        ? "Хронология"
        : view.index >= 0
          ? chapterLabel(view.index)
          : "Четверть";
}

export function isMenuOpen(): boolean {
  return document.body.classList.contains("menu-open");
}

export function toggleMenu(open?: boolean) {
  const next = open ?? !isMenuOpen();
  document.body.classList.toggle("menu-open", next);
  $("title-btn").setAttribute("aria-expanded", String(next));
}

export function setView(v: View) {
  view = v;
  const isFinal = v.kind === "final";
  const isChrono = v.kind === "chrono";
  $("schedule-view").hidden = isFinal || isChrono;
  $("final-view").hidden = !isFinal;
  $("chrono-view").hidden = !isChrono;
  $("page-foot").hidden = isChrono;
  $("week-nav").classList.toggle("hidden", isFinal || isChrono);
  $("final-tabs").classList.toggle("hidden", !isFinal);
  document.body.classList.toggle("in-final", isFinal);
  if (isFinal || isChrono) window.scrollTo({ top: 0, behavior: "instant" });
  renderMenu();
}

export function syncChapterFromQuarter() {
  if (view.kind !== "chapter") return;
  const idx = quarters.findIndex((q) => q.id === currentQuarterId);
  view = { kind: "chapter", index: idx >= 0 ? idx : quarters.findIndex((q) => q.is_current) };
  renderMenu();
}

export async function loadQuarters() {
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

export async function getWeekData(quarterId: string | null, weekId: string | null): Promise<ScheduleResponse> {
  const key = cacheKey(quarterId, weekId);
  const cached = weekCache.get(key);
  if (cached) return cached;
  const res = await invoke<ScheduleResponse>("fetch_schedule", { weekId, quarterId });
  weekCache.set(key, res);
  if (res.week_id) weekCache.set(cacheKey(res.quarter_id, res.week_id), res);
  saveOfflineWeek(key, res);
  return res;
}

/** Every week of a quarter, oldest first (cached; one request at a time). */
export async function loadQuarterWeeks(qid: string, onProgress?: (n: number) => void): Promise<ScheduleResponse[]> {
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

export function initMenu(handlers: {
  openChapter: (index: number, quarterId: string) => void;
  showFinal: () => void;
  showChrono: () => void;
}) {
  $("title-btn").addEventListener("click", () => toggleMenu());
  $("menu-backdrop").addEventListener("click", () => toggleMenu(false));
  $("view-menu").addEventListener("click", (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>(".menu-item");
    if (!btn || btn.disabled) return;
    toggleMenu(false);
    if (btn.dataset.final) {
      handlers.showFinal();
    } else if (btn.dataset.chrono) {
      handlers.showChrono();
    } else {
      const i = Number(btn.dataset.index);
      const q = quarters[i];
      if (q) handlers.openChapter(i, q.id);
    }
  });
}
