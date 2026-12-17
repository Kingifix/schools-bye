import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { chooseGoal, chooseSubjectGoal, goalHint, goalOf, loadGoalState, resetGoalState, showGoalDetails, subjectGoals, sumOf } from "./goals";
import { jumpToDay, swipesEnabled } from "./schedule";
import { closeSheet, isSheetOpen, onLongPress, openSheet } from "./sheet";
import { chapterLabel, isMenuOpen, loadQuarterWeeks, quarters, setView, view } from "./state";
import { store, userStore } from "./store";
import type { FinalCell, FinalReport, FinalRow, Item, ManualMark, ScheduleResponse, SubjView } from "./types";
import {
  $,
  escapeHtml,
  handleError,
  haptic,
  indexAliases,
  isSame,
  isoOfDay,
  markLevel,
  markNumbers,
  mondayOf,
  MONTHS_GEN,
  setBusy,
  shortDate,
  shortSubject,
  toast,
  todayIso,
} from "./utils";

let finalLoading = false;
export let lastReport: FinalReport | null = store.get<FinalReport>("last-final");
if (lastReport) indexAliases(lastReport);

const FINAL_TTL = 5 * 60_000;
let lastFinalAt = store.get<number>("final-at") ?? 0;

export function invalidateFinalCache() {
  lastFinalAt = 0;
  store.set("final-at", 0);
}

const NEED_QUARTER = 3;
const NEED_HALF = 3;

export let manualMarks: ManualMark[] = [];
export let hiddenSubjects: string[] = [];
export let mergedSubjects: Record<string, string> = {};

export type FinalTab = "current" | "table";
let finalTab: FinalTab = "current";

export function loadFinalUserState() {
  manualMarks = userStore.get<ManualMark[]>("manual-marks") ?? [];
  hiddenSubjects = userStore.get<string[]>("hidden-subjects") ?? [];
  mergedSubjects = userStore.get<Record<string, string>>("merged-subjects") ?? {};
  loadGoalState();
}

export function resetFinalState() {
  manualMarks = [];
  hiddenSubjects = [];
  mergedSubjects = {};
  lastReport = null;
  lastFinalAt = 0;
  resetGoalState();
  $("current-wrap").innerHTML = "";
  $("final-table-wrap").innerHTML = "";
}

const isHidden = (name: string) => hiddenSubjects.some((h) => isSame(h, name));
const halvesOf = (r: FinalRow): [boolean, boolean] => r.halves ?? [!!r.half, !!r.half];

function periodLabel(row: FinalRow, col: number): string {
  if (col === 4) return "Год";
  return halvesOf(row)[col >> 1] ? `${(col >> 1) + 1} полугодие` : chapterLabel(col);
}

function mergeTarget(name: string): string | undefined {
  let cur = name;
  const seen = new Set<string>();
  for (let i = 0; i < 10; i++) {
    const entry = Object.entries(mergedSubjects).find(([k]) => isSame(k, cur));
    if (!entry || seen.has(entry[1])) break;
    seen.add(entry[1]);
    cur = entry[1];
  }
  return cur !== name ? cur : undefined;
}

function mergedInto(target: string): string[] {
  return Object.entries(mergedSubjects)
    .filter(([, v]) => isSame(v, target))
    .map(([k]) => k);
}

function matchesSubj(s: SubjView, name: string): boolean {
  return isSame(s.subject, name) || (s.merged?.some((m) => isSame(m, name)) ?? false);
}

export function unhideSubject(index: number) {
  hiddenSubjects.splice(index, 1);
  userStore.set("hidden-subjects", hiddenSubjects);
  if (lastReport) renderFinal(lastReport);
}

export function unmergePair(srcKey: string) {
  delete mergedSubjects[srcKey];
  userStore.set("merged-subjects", mergedSubjects);
  if (lastReport) renderFinal(lastReport);
}

function setFinalTab(tab: FinalTab) {
  finalTab = tab;
  $("final-current-pane").hidden = tab !== "current";
  $("final-table-pane").hidden = tab !== "table";
  $("final-tabs")
    .querySelectorAll<HTMLButtonElement>("[data-tab]")
    .forEach((b) => b.classList.toggle("active", b.dataset.tab === tab));
  window.scrollTo({ top: 0, behavior: "instant" });
}

function viewSubjects(report: FinalReport): SubjView[] {
  const cur = report.current;
  if (!cur) return [];
  const prevQ = cur.index > 0 ? cur.index - 1 : 0;
  const base: SubjView[] = cur.subjects.map((s) => {
    const prevItems: Item[] =
      s.prev_refs && s.prev_refs.length === (s.prev?.length ?? 0)
        ? s.prev_refs.map((r) => ({ v: r.v, prev: true, week: r.week, dom: r.dom, qIndex: prevQ }))
        : (s.prev ?? []).map((v) => ({ v, prev: true, qIndex: prevQ }));
    const curItems: Item[] =
      s.mark_refs && s.mark_refs.length === s.marks.length
        ? s.mark_refs.map((r) => ({ v: r.v, week: r.week, dom: r.dom, qIndex: cur.index }))
        : s.marks.map((v) => ({ v, qIndex: cur.index }));
    const items: Item[] = [...prevItems, ...curItems];
    const prevLen = prevItems.length;
    const mine = manualMarks
      .filter((m) => m.q === cur.index && isSame(m.subject, s.subject))
      .sort((a, b) => a.pos - b.pos || a.iso.localeCompare(b.iso));
    mine.forEach((m, k) =>
      items.splice(prevLen + Math.min(m.pos, s.marks.length) + k, 0, {
        v: m.value,
        manual: m.id,
        week: mondayOf(m.iso),
        dom: Number(m.iso.slice(8, 10)),
        qIndex: m.q,
      }),
    );
    const nums = items.map((i) => i.v);
    return { ...s, items, avg: nums.length ? sumOf(nums) / nums.length : 0 };
  });

  const merged = new Set<number>();
  for (let i = 0; i < base.length; i++) {
    const tName = mergeTarget(base[i].subject);
    if (!tName) continue;
    const ti = base.findIndex((x, idx) => idx !== i && isSame(x.subject, tName));
    if (ti === -1) continue;
    const dst = base[ti];
    const src = base[i];
    const prevItems = [...dst.items.filter((x) => x.prev), ...src.items.filter((x) => x.prev)];
    const curItems = [...dst.items.filter((x) => !x.prev), ...src.items.filter((x) => !x.prev)];
    const items = [...prevItems, ...curItems];
    const nums = items.map((x) => x.v);
    base[ti] = {
      ...dst,
      marks: [...dst.marks, ...src.marks],
      items,
      avg: nums.length ? sumOf(nums) / nums.length : 0,
      merged: [...(dst.merged ?? []), src.subject],
    };
    merged.add(i);
  }
  return base.filter((_, i) => !merged.has(i));
}

function tableRows(report: FinalReport): FinalRow[] {
  const cur = report.current;
  const hasMerges = Object.keys(mergedSubjects).length > 0;
  if (!hasMerges && (!cur || !manualMarks.length)) return report.rows;

  let rows: FinalRow[] = report.rows.map((r) => ({
    ...r,
    quarters: r.quarters.map((c) => ({ ...c, marks: [...c.marks] })),
    year: { ...r.year },
  }));

  if (hasMerges) {
    const removed = new Set<number>();
    const rowMatches = (r: FinalRow, name: string) => isSame(r.subject, name) || (!!r.full && isSame(r.full, name));
    for (let i = 0; i < rows.length; i++) {
      const tName = mergeTarget(rows[i].full ?? rows[i].subject) ?? mergeTarget(rows[i].subject);
      if (!tName) continue;
      const ti = rows.findIndex((x, idx) => idx !== i && rowMatches(x, tName));
      if (ti === -1) continue;
      const dst = rows[ti];
      const src = rows[i];
      for (let q = 0; q < dst.quarters.length; q++) {
        const dc = dst.quarters[q];
        const sc = src.quarters[q];
        if (dc.value && !dc.computed) continue;
        const combined = [...dc.marks, ...sc.marks];
        if (combined.length) {
          const avg = sumOf(combined) / combined.length;
          dst.quarters[q] = { ...dc, value: avg.toFixed(2), num: avg, computed: true, predicted: false, count: combined.length, marks: combined };
        } else if (!dc.value && sc.value) {
          dst.quarters[q] = { ...sc };
        }
      }
      if (!(dst.year.value && !dst.year.computed)) {
        const ns = dst.quarters.map((c) => c.num).filter((x): x is number => x !== null);
        if (ns.length) {
          const a = sumOf(ns) / ns.length;
          dst.year = { ...dst.year, value: a.toFixed(2), num: a, computed: true, predicted: false };
        }
      }
      removed.add(i);
    }
    rows = rows.filter((_, i) => !removed.has(i));
  }

  if (!cur) return rows;
  const subs = viewSubjects(report);
  return rows.map((r) => {
    const s = subs.find((x) => isSame(x.subject, r.subject) || (!!r.full && isSame(x.subject, r.full)));
    if (!s || (!s.items.some((i) => i.manual) && !s.merged?.length)) return r;
    const col = halvesOf(r)[cur.index >> 1] ? cur.index | 1 : cur.index;
    const cell = r.quarters[col];
    if (cell.value && !cell.computed) return r;
    const nums = s.items.map((i) => i.v);
    if (!nums.length) return r;
    const qCells = r.quarters.map((c, i) =>
      i === col ? { ...c, value: s.avg.toFixed(2), num: s.avg, computed: true, predicted: false, count: nums.length, marks: nums } : c,
    );
    let year = r.year;
    if (!(year.value && !year.computed)) {
      const ns = qCells.map((c) => c.num).filter((x): x is number => x !== null);
      if (ns.length) {
        const a = sumOf(ns) / ns.length;
        year = { ...year, value: a.toFixed(2), num: a, computed: true, predicted: false };
      }
    }
    return { ...r, quarters: qCells, year };
  });
}

function markChips(items: Item[], subjIdx: number, need: number): string {
  const real = items
    .map((it, mi) => {
      const sep = !it.prev && mi > 0 && items[mi - 1].prev ? `<span class="cur-sep"></span>` : "";
      const clickable = !!it.manual || (!!it.week && !!it.dom);
      const cls = `cur-mark ${markLevel(it.v)}${it.prev ? " prev" : ""}${it.manual ? " manual" : ""}${clickable ? " tap" : ""}`;
      const attrs = it.manual
        ? ` data-manual="${it.manual}"`
        : clickable
          ? ` data-si="${subjIdx}" data-mi="${mi}"`
          : "";
      return `${sep}<span class="${cls}"${attrs}>${it.v}</span>`;
    })
    .join("");
  const missing = Math.max(0, need - items.length);
  const slots = missing > 0 ? `<span class="cur-mark slot" aria-hidden="true">&nbsp;</span>`.repeat(missing) : "";
  return real + slots;
}

/** Quiet, single-line metadata without noisy pill badges. */
function subjectMeta(s: SubjView): string {
  const parts: string[] = [];
  if (s.half) parts.push("полугодие");
  if (s.merged?.length) parts.push(`+ ${s.merged.map(shortSubject).join(", ")}`);
  if (s.subject in subjectGoals) {
    const g = goalOf(s.subject);
    parts.push(g === null ? "без цели" : `цель ${g}`);
  }
  return parts.length ? `<div class="cur-meta">${escapeHtml(parts.join(" · "))}</div>` : "";
}

export function renderCurrent(report: FinalReport) {
  const cur = report.current;
  const wrap = $("current-wrap");
  $("final-add-mark").hidden = !cur;
  if (!cur) {
    wrap.innerHTML = `<p class="empty">Текущая четверть не определена</p>`;
    return;
  }
  const subjects = viewSubjects(report);
  if (subjects.length === 0) {
    wrap.innerHTML = `<p class="empty">В этой четверти пока нет предметов</p>`;
    return;
  }
  wrap.innerHTML = subjects
    .map((s, i) => {
      if (isHidden(s.subject)) return "";
      const has = s.items.length > 0;
      const need = s.half ? NEED_HALF : NEED_QUARTER;
      const hint = goalHint(s, i);
      return `<div class="cur-row" data-i="${i}">
        <div class="cur-head">
          <button class="cur-subj-btn" data-menu="${i}">${escapeHtml(shortSubject(s.subject))}</button>
          <span class="cur-avg ${markLevel(has ? s.avg : null)}">${has ? s.avg.toFixed(2) : "—"}</span>
        </div>
        ${subjectMeta(s)}
        <div class="cur-marks">${markChips(s.items, i, need)}</div>
        ${hint ? `<div class="cur-goal-wrap">${hint}</div>` : ""}
      </div>`;
    })
    .join("");
}

function cellHtml(c: FinalCell, rowIdx: number, col: number): string {
  if (!c.value) return `<td class="empty-cell">·</td>`;
  const cls = `${markLevel(c.num)}${c.computed ? " computed" : ""}`;
  return `<td><button class="final-chip ${cls}" data-row="${rowIdx}" data-col="${col}">${escapeHtml(c.value)}</button></td>`;
}

function rowCells(r: FinalRow, i: number): string {
  const halves = halvesOf(r);
  return r.quarters
    .map((c, q) => (halves[q >> 1] && q % 2 === 0 ? `<td class="blank-cell"></td>` : cellHtml(c, i, q)))
    .join("");
}

export function renderFinal(report: FinalReport) {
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

// ---------- subject actions & manual marks ----------

function saveManual() {
  userStore.set("manual-marks", manualMarks);
  if (lastReport) renderFinal(lastReport);
}

function valueGrid(picked?: number): string {
  const opts = [10, 9, 8, 7, 6, 5, 4, 3, 2, 1]
    .map((v) => `<button class="goal-opt ${markLevel(v)}${v === picked ? " picked" : ""}" data-url="v${v}">${v}</button>`)
    .join("");
  return `<div class="goal-grid">${opts}</div>`;
}

function chooseMergeTarget(main: string) {
  if (!lastReport) return;
  const fromCur = viewSubjects(lastReport)
    .filter((x) => !isHidden(x.subject) && !isSame(x.subject, main))
    .map((x) => x.subject);
  const fromRows = tableRows(lastReport)
    .filter((r) => !isHidden(r.subject) && !isSame(r.subject, main) && !(r.full && isSame(r.full, main)))
    .map((r) => r.full ?? r.subject);
  const targets = fromCur.length ? fromCur : fromRows;
  if (!targets.length) return toast("Нет других предметов для объединения");
  openSheet(
    `<div class="sheet-title">Объединить «${escapeHtml(shortSubject(main))}»</div>
     <p class="sheet-sub">Выбери предмет, который присоединится к этому.</p>
     <div class="pick-list">${targets
       .map((t, i) => `<div class="sheet-item" data-url="${i}">${escapeHtml(shortSubject(t))}</div>`)
       .join("")}</div>`,
    (el) => {
      const picked = targets[Number(el.dataset.url)];
      if (!picked) return;
      for (const [k, v] of Object.entries(mergedSubjects)) {
        if (isSame(v, picked)) mergedSubjects[k] = main;
      }
      mergedSubjects[picked] = main;
      userStore.set("merged-subjects", mergedSubjects);
      closeSheet();
      if (lastReport) renderFinal(lastReport);
      toast(`«${shortSubject(main)}» + «${shortSubject(picked)}»`);
    },
  );
}

function unmergeSubject(target: string) {
  let changed = false;
  for (const [k, v] of Object.entries(mergedSubjects)) {
    if (isSame(v, target) || isSame(k, target)) {
      delete mergedSubjects[k];
      changed = true;
    }
  }
  if (!changed) return;
  userStore.set("merged-subjects", mergedSubjects);
  if (lastReport) renderFinal(lastReport);
  toast(`«${shortSubject(target)}» разъединён`);
}

function subjectMenu(s: SubjView) {
  const mergedNames = mergedInto(s.subject);
  const curIdx = lastReport?.current?.index;
  openSheet(
    `<div class="sheet-title">${escapeHtml(shortSubject(s.subject))}</div>
     ${curIdx !== undefined ? `<button class="set-btn" data-url="add">Внести свою отметку</button>` : ""}
     <button class="set-btn" data-url="goal" style="margin-top:8px">Своя цель для предмета</button>
     <button class="set-btn" data-url="merge" style="margin-top:8px">Объединить с другим предметом</button>
     ${mergedNames.length ? `<button class="set-btn" data-url="unmerge" style="margin-top:8px">Разъединить (${escapeHtml(mergedNames.map(shortSubject).join(", "))})</button>` : ""}
     <button class="set-btn" data-url="hide" style="margin-top:8px">Скрыть предмет</button>
     <p class="sheet-sub">Скрытые и объединённые предметы можно вернуть в настройках.</p>`,
    (el) => {
      const k = el.dataset.url!;
      closeSheet();
      if (k === "add" && curIdx !== undefined) return pickLesson(curIdx, s);
      if (k === "goal") return chooseSubjectGoal(s, () => lastReport && renderCurrent(lastReport));
      if (k === "merge") return chooseMergeTarget(s.subject);
      if (k === "unmerge") return unmergeSubject(s.subject);
      hiddenSubjects.push(s.subject);
      userStore.set("hidden-subjects", hiddenSubjects);
      if (lastReport) renderFinal(lastReport);
      toast(`«${shortSubject(s.subject)}» скрыт`);
    },
  );
}

export function startAddMark() {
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
  if (!isSheetOpen()) return;
  const today = todayIso();
  const lessons: { iso: string; number: number; label: string }[] = [];
  for (const w of weeks) {
    w.days.forEach((day, di) => {
      const iso = isoOfDay(day, di, w.week_id);
      if (!iso || iso > today) return;
      for (const l of day.lessons) {
        if (l.mark || !matchesSubj(s, l.subject)) continue;
        if (manualMarks.some((m) => m.iso === iso && m.number === l.number && matchesSubj(s, m.subject))) continue;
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
      const dated: string[] = [];
      for (const w of weeks) {
        w.days.forEach((day, di) => {
          const iso = isoOfDay(day, di, w.week_id);
          if (!iso) return;
          for (const l of day.lessons) {
            if (l.mark && matchesSubj(s, l.subject)) markNumbers(l.mark).forEach(() => dated.push(iso));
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
     <button class="set-btn" data-url="open" style="margin-top:8px">Открыть урок в расписании</button>
     <button class="goal-off" data-url="del" style="margin-top:8px">Удалить отметку</button>`,
    (el) => {
      const k = el.dataset.url!;
      if (k === "open") {
        closeSheet();
        const qid = quarters[m.q]?.id ?? quarters.find((q) => q.is_current)?.id ?? null;
        jumpToDay(qid, mondayOf(m.iso), Number(m.iso.slice(8, 10)), m.subject, String(m.value));
        return;
      }
      if (k === "del") manualMarks = manualMarks.filter((x) => x.id !== id);
      else m.value = Number(k.slice(1));
      saveManual();
      closeSheet();
    },
  );
}

function showFinalLegend() {
  openSheet(
    `<div class="sheet-title">Обозначения</div>
     <p class="final-legend" style="margin:8px 0"><span class="legend-chip">8.40</span> — учитель ещё не выставил: среднее по отметкам за недели или прогноз schools.by</p>
     <p class="final-legend" style="margin:8px 0"><span class="legend-chip own">9</span> — твоя отметка, внесённая вручную: есть только в приложении, учитывается в среднем и прогнозе</p>
     <p class="final-legend" style="margin:8px 0"><span class="legend-chip slot">&nbsp;</span> — пустой слот: столько отметок ещё не хватает для аттестации (нужно минимум 3)</p>
     <p class="sheet-sub" style="margin-top:12px">Нажми на любую отметку, чтобы открыть этот день в расписании. Нажми на название предмета — для цели, объединения или скрытия.</p>
     <button class="update-go" data-url="ok">Понятно</button>`,
    () => closeSheet(),
  );
}

export async function showFinal(force = false) {
  setView({ kind: "final" });
  setFinalTab(finalTab);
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

export function initFinal() {
  $("final-goal").addEventListener("click", () => chooseGoal(() => lastReport && renderCurrent(lastReport)));
  $("final-add-mark").addEventListener("click", startAddMark);
  $("final-reload").addEventListener("click", () => showFinal(true));
  $("final-help").addEventListener("click", showFinalLegend);

  $("final-tabs").addEventListener("click", (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>("[data-tab]");
    if (btn) setFinalTab(btn.dataset.tab as FinalTab);
  });

  // Horizontal swipe in Final view to switch between "Четверть" and "Итоговые"
  {
    const el = $("final-view");
    let startX = 0;
    let startY = 0;
    let tracking = false;
    let locked: "x" | "y" | null = null;
    let dx = 0;
    const reset = () => {
      el.style.transition = "transform 0.18s ease-out";
      el.style.transform = "";
      window.setTimeout(() => (el.style.transition = ""), 190);
    };
    el.addEventListener(
      "touchstart",
      (e) => {
        if (!swipesEnabled || view.kind !== "final" || isSheetOpen() || isMenuOpen()) return;
        if (e.touches.length !== 1 || window.getSelection()?.toString()) return;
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
        const canGo = (dx < 0 && finalTab === "current") || (dx > 0 && finalTab === "table");
        const damped = canGo ? Math.max(-56, Math.min(56, dx * 0.35)) : Math.max(-16, Math.min(16, dx * 0.12));
        el.style.transform = `translateX(${damped}px)`;
      },
      { passive: true },
    );
    const end = () => {
      if (!tracking) return;
      tracking = false;
      const wasX = locked === "x";
      locked = null;
      reset();
      if (!wasX || Math.abs(dx) < 55) return;
      if (dx < 0 && finalTab === "current") {
        haptic("tick");
        setFinalTab("table");
      } else if (dx > 0 && finalTab === "table") {
        haptic("tick");
        setFinalTab("current");
      }
    };
    el.addEventListener("touchend", end, { passive: true });
    el.addEventListener("touchcancel", () => {
      tracking = false;
      locked = null;
      reset();
    });
  }

  $("current-wrap").addEventListener("click", (e) => {
    const target = e.target as HTMLElement;
    const subjBtn = target.closest<HTMLElement>(".cur-subj-btn");
    if (subjBtn && lastReport) {
      const s = viewSubjects(lastReport)[Number(subjBtn.dataset.menu)];
      if (s) return subjectMenu(s);
    }
    const manual = target.closest<HTMLElement>(".cur-mark.manual");
    if (manual?.dataset.manual) return editManual(manual.dataset.manual);
    const markEl = target.closest<HTMLElement>(".cur-mark[data-si]");
    if (markEl && lastReport) {
      const s = viewSubjects(lastReport)[Number(markEl.dataset.si)];
      const it = s?.items[Number(markEl.dataset.mi)];
      if (s && it?.week && it.dom) {
        const qid = it.qIndex !== undefined ? (quarters[it.qIndex]?.id ?? null) : (quarters.find((q) => q.is_current)?.id ?? null);
        jumpToDay(qid, it.week, it.dom, s.subject, String(it.v));
        return;
      }
    }
    const goalBtn = target.closest<HTMLElement>(".goal-line");
    if (goalBtn && lastReport) {
      const s = viewSubjects(lastReport)[Number(goalBtn.dataset.goal)];
      if (s) showGoalDetails(s, () => lastReport && renderCurrent(lastReport));
    }
  });

  onLongPress(
    $("current-wrap"),
    (row) => {
      const s = lastReport && viewSubjects(lastReport)[Number(row.dataset.i)];
      if (s) subjectMenu(s);
    },
    ".cur-row",
  );

  onLongPress(
    $("final-table-wrap"),
    (tr) => {
      const r = lastReport && tableRows(lastReport)[Number(tr.dataset.row)];
      if (!r) return;
      const name = r.full ?? r.subject;
      const mergedNames = mergedInto(name);
      openSheet(
        `<div class="sheet-title">${escapeHtml(shortSubject(r.subject))}</div>
         <button class="set-btn" data-url="merge">Объединить с другим предметом</button>
         ${mergedNames.length ? `<button class="set-btn" data-url="unmerge" style="margin-top:8px">Разъединить (${escapeHtml(mergedNames.map(shortSubject).join(", "))})</button>` : ""}
         <button class="set-btn" data-url="hide" style="margin-top:8px">Скрыть предмет</button>
         <p class="sheet-sub">Скрытые и объединённые предметы можно вернуть в настройках.</p>`,
        (el) => {
          const k = el.dataset.url!;
          closeSheet();
          if (k === "merge") return chooseMergeTarget(name);
          if (k === "unmerge") return unmergeSubject(name);
          hiddenSubjects.push(r.subject);
          userStore.set("hidden-subjects", hiddenSubjects);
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

  listen<{ quarter: number; weeks: number; label: string }>("final-progress", (e) => {
    if (view.kind !== "final") return;
    const { quarter, weeks, label } = e.payload;
    $("final-status").textContent = `Собираю отметки · ${chapterLabel(quarter)} · неделя ${weeks}${label ? ` (${label})` : ""}`;
  });
}
