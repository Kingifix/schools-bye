import { closeSheet, openSheet } from "./sheet";
import { userStore } from "./store";
import type { SubjView } from "./types";
import { $, escapeHtml, markLevel, shortSubject } from "./utils";

export let goal: number | null = null;
export let goalPins: Record<string, string> = {};
export let subjectGoals: Record<string, number> = {};

export function loadGoalState() {
  goal = userStore.get<number>("goal");
  goalPins = userStore.get<Record<string, string>>("goal-pins") ?? {};
  subjectGoals = userStore.get<Record<string, number>>("subject-goals") ?? {};
  renderGoalButton();
}

export function resetGoalState() {
  goal = null;
  goalPins = {};
  subjectGoals = {};
  renderGoalButton();
}

export const goalOf = (subject: string): number | null =>
  subject in subjectGoals ? subjectGoals[subject] || null : goal;

const MAX_PLAN = 40;
export const CHECK_SVG = `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>`;

interface Plan {
  key: string;
  marks: number[];
}

export const allMarks = (s: SubjView) => s.items.map((i) => i.v);
export const sumOf = (a: number[]) => a.reduce((x, y) => x + y, 0);

/** Period mark is rounded average, so goal g needs avg >= g - 0.5, i.e. 2*sum >= (2g - 1)*n. */
export const deficit = (sum: number, n: number, g: number) => (2 * g - 1) * n - 2 * sum;

export function minCount(sum: number, n: number, g: number): number {
  const d = deficit(sum, n, g);
  if (d <= 0 && n > 0) return 0;
  return Math.max(1, Math.ceil(d / (21 - 2 * g)));
}

function evenPlan(sum: number, n: number, g: number, k: number): number[] | null {
  const need = Math.max(k, Math.ceil(((2 * g - 1) * (n + k) - 2 * sum) / 2));
  if (need > 10 * k) return null;
  const base = Math.floor(need / k);
  const r = need % k;
  return [...Array<number>(r).fill(base + 1), ...Array<number>(k - r).fill(base)];
}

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

export function planChips(marks: number[]): string {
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

/** Clean bottom-of-card goal row (no parentheses clutter). */
export function goalHint(s: SubjView, i: number): string {
  const g = goalOf(s.subject);
  if (g === null) return "";
  const all = allMarks(s);
  const [sum, n] = [sumOf(all), all.length];
  const k0 = minCount(sum, n, g);
  if (k0 === 0) {
    return `<button class="goal-line reached" data-goal="${i}">${CHECK_SVG}<span>Цель ${g} достигнута</span></button>`;
  }
  if (k0 > MAX_PLAN) {
    return `<button class="goal-line" data-goal="${i}"><span class="goal-line-lbl">До ${g}:</span><span class="goal-ok">${MAX_PLAN}+</span></button>`;
  }
  const pin = goalPins[s.subject];
  const marks = (pin && planFor(pin, sum, n, g)) || evenPlan(sum, n, g, k0)!;
  return `<button class="goal-line" data-goal="${i}"><span class="goal-line-lbl">До ${g}:</span>${planChips(marks)}</button>`;
}

export function renderGoalButton() {
  $("goal-label").textContent = goal === null ? "Цель" : `Цель ${goal}`;
  $("final-goal").classList.toggle("on", goal !== null);
}

export function chooseGoal(onChange: () => void) {
  const opts = [10, 9, 8, 7, 6, 5, 4]
    .map((g) => `<button class="goal-opt ${markLevel(g)}${g === goal ? " picked" : ""}" data-url="${g}">${g}</button>`)
    .join("");
  openSheet(
    `<div class="sheet-title">Целевая отметка</div>
     <p class="sheet-sub">Покажу у каждого предмета, какие отметки нужно получить. Нажми на предмет, чтобы задать ему свою цель.</p>
     <div class="goal-grid">${opts}</div>
     <button class="goal-off" data-url="off">Без цели</button>`,
    (el) => {
      const v = el.dataset.url!;
      goal = v === "off" ? null : Number(v);
      userStore.set("goal", goal);
      closeSheet();
      renderGoalButton();
      onChange();
    },
  );
}

export function chooseSubjectGoal(s: SubjView, onChange: () => void) {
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
      userStore.set("subject-goals", subjectGoals);
      closeSheet();
      onChange();
    },
  );
}

export function showGoalDetails(s: SubjView, onChange: () => void) {
  const g = goalOf(s.subject);
  if (g === null) return;
  const all = allMarks(s);
  const [sum, n] = [sumOf(all), all.length];
  const avg = n ? sum / n : 0;
  const title = `<div class="sheet-title">${escapeHtml(shortSubject(s.subject))} → ${g}</div>`;
  const sub = `<p class="sheet-sub">Сейчас ${n ? avg.toFixed(2) : "—"} · ${n} отм.${s.half ? " за полугодие" : ""}. Для ${g} нужно среднее от ${(g - 0.5).toFixed(1)}.</p>`;
  const d = deficit(sum, n, g);

  if (n > 0 && d <= 0) {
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
      }<p class="sheet-sub plan-foot">Выбери вариант — он будет показан в списке. Нажми на название предмета, чтобы сменить его цель.</p>`,
      (el) => {
        const key = el.dataset.url!;
        if (key === list[0]?.key) delete goalPins[s.subject];
        else goalPins[s.subject] = key;
        userStore.set("goal-pins", goalPins);
        onChange();
        render();
      },
    );
  };
  render();
}
