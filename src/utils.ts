import { invoke } from "@tauri-apps/api/core";
import { store } from "./store";
import type { Day, FinalReport, MarkColor, NativeBridge } from "./types";

export const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

export const native = () => (window as unknown as { AndroidNative?: NativeBridge }).AndroidNative;
export const isIOS =
  /iPad|iPhone|iPod/.test(navigator.userAgent) ||
  (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);

/** Soft haptic feedback: tick for taps, thud for long presses. */
let hapticLevel: number = store.get<number>("haptic") ?? 2; // 0 off, 1 soft, 2 strong
export const getHapticLevel = () => hapticLevel;
export function setHapticLevel(level: number) {
  hapticLevel = level;
  store.set("haptic", level);
}

export function haptic(kind: "tick" | "thud" = "tick") {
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
    const el = (e.target as HTMLElement).closest<HTMLElement>(
      "button, [data-url], .lesson, .chrono-mark, .menu-item, a.hw-link, .cur-mark",
    );
    if (el && !(el as HTMLButtonElement).disabled && el.dataset?.url !== "haptic") haptic();
  },
  true,
);

/** Full subject names -> the short name used in the final table. */
const fullToShort = new Map<string, string>();
export function indexAliases(report: FinalReport) {
  for (const r of report.rows) if (r.full && r.full !== r.subject) fullToShort.set(r.full, r.subject);
}
export function clearAliases() {
  fullToShort.clear();
}

export function tokens(s: string): string[] {
  return s
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
}

/** "Ист. Бел. в кон. всем. ист." matches "История Беларуси в контексте всемирной истории". */
export function sameSubject(a: string, b: string): boolean {
  const [ta, tb] = [tokens(a), tokens(b)];
  return ta.length > 0 && ta.length === tb.length && ta.every((x, i) => x.startsWith(tb[i]) || tb[i].startsWith(x));
}

export const isSame = (a: string, b: string) => a === b || sameSubject(a, b);

/** Short display name: "Физическая культура(Плавание)" → "Плавание", "Физ. к. и зд." → "Физ. к.". */
export function shortSubject(name: string): string {
  for (const [full, short] of fullToShort) {
    if (full === name || sameSubject(full, name)) {
      name = short;
      break;
    }
  }
  const paren = name.match(/\(\s*([^)]+?)\s*\)/);
  if (paren) return paren[1].charAt(0).toUpperCase() + paren[1].slice(1);
  if (/^физ(ическая)?\.?\s*к(ульт|\.)/i.test(name)) return "Физ. к.";
  if (name.includes(".")) return name.replace(/\s+(в|и)\s+.*$/, "");
  return name;
}

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

export function linkify(text: string): string {
  return escapeHtml(text).replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1" class="hw-link">$1</a>');
}

export const MARK_COLORS: MarkColor[] = ["red", "yellow", "green"];
export const defaultColor = (m: number): MarkColor => (m <= 7 ? "red" : m === 8 ? "yellow" : "green");
let markColors: Record<string, MarkColor> = store.get<Record<string, MarkColor>>("mark-colors") ?? {};
export const getMarkColors = () => markColors;
export function setMarkColors(next: Record<string, MarkColor>) {
  markColors = next;
  store.set("mark-colors", markColors);
}
export const colorOf = (m: number): MarkColor => markColors[m] ?? defaultColor(m);

export function markLevel(value: number | null): string {
  if (value === null || Number.isNaN(value)) return "mark-neutral";
  const r = Math.min(10, Math.max(1, Math.round(value)));
  return `mark-${colorOf(r)}`;
}

export function markNumbers(mark: string): number[] {
  return (mark.match(/\b(10|[1-9])\b/g) ?? []).map(Number);
}

export function levelOfMark(mark: string): string {
  const nums = markNumbers(mark);
  if (nums.length === 0) return "mark-neutral";
  return markLevel(nums.reduce((a, b) => a + b, 0) / nums.length);
}

let toastTimer: number | undefined;
export function toast(msg: string) {
  const t = $("toast");
  t.textContent = msg;
  t.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => t.classList.remove("show"), 2600);
}

export function setBusy(busy: boolean) {
  $("progress-bar").classList.toggle("active", busy);
  $("reload-pill").classList.toggle("spinning", busy);
}

let loginHandler: ((msg: string) => void) | null = null;
export function setLoginHandler(fn: (msg: string) => void) {
  loginHandler = fn;
}

export function handleError(e: unknown) {
  const msg = String(e);
  console.error(msg);
  if (msg.includes("SESSION_EXPIRED")) {
    loginHandler?.("Сессия истекла, войдите снова");
  } else if (msg.includes("NETWORK")) {
    toast("Нет связи с schools.by");
  } else {
    toast("Ошибка: " + msg.slice(0, 80));
  }
}

export const pad2 = (n: number) => String(n).padStart(2, "0");
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export const MONTHS = ["янв", "фев", "мар", "апр", "ма", "июн", "июл", "авг", "сен", "окт", "ноя", "дек"];
export const MONTHS_GEN = [
  "января", "февраля", "марта", "апреля", "мая", "июня",
  "июля", "августа", "сентября", "октября", "ноября", "декабря",
];

export function isoAddDays(iso: string, n: number): string {
  const [y, m, d] = iso.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return t.toISOString().slice(0, 10);
}

/** "16 ноября 2026 г." / "16.11.2026" -> "2026-11-16" */
export function parseRuDate(s: string): string | null {
  const num = s.match(/(\d{1,2})\.(\d{1,2})\.(\d{4})/);
  let d: number, m: number, y: number;
  if (num) {
    [d, m, y] = [Number(num[1]), Number(num[2]), Number(num[3])];
  } else {
    const w = s.toLowerCase().match(/(\d{1,2})\s+([а-яё]+)\s+(\d{4})/);
    if (!w) return null;
    const idx = MONTHS.findIndex((p) => (p === "ма" ? w[2] === "мая" || w[2] === "май" : w[2].startsWith(p)));
    if (idx < 0) return null;
    [d, m, y] = [Number(w[1]), idx + 1, Number(w[3])];
  }
  return `${y}-${pad2(m)}-${pad2(d)}`;
}

export function mondayOf(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  const wd = (new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7;
  return isoAddDays(iso, -wd);
}

export function todayIso(): string {
  const n = new Date();
  return `${n.getFullYear()}-${pad2(n.getMonth() + 1)}-${pad2(n.getDate())}`;
}

export const shortDate = (iso: string) => `${Number(iso.slice(8, 10))}.${Number(iso.slice(5, 7))}`;

/** "2026-12-07" -> "7.12–13.12" (Monday to Sunday). */
export function weekRange(monday: string): string {
  return `${shortDate(monday)}–${shortDate(isoAddDays(monday, 6))}`;
}

export function isoOfDay(day: Day, dayIndex: number, weekId: string | null): string | null {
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

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} Б`;
  if (bytes < 1048576) return `${(bytes / 1024).toFixed(0)} КБ`;
  return `${(bytes / 1048576).toFixed(1)} МБ`;
}
