import { openUrl } from "@tauri-apps/plugin-opener";
import { $, haptic } from "./utils";

/** Long press (~0.5 s) on `el` (or a `selector` match inside it); the click that follows is swallowed. */
export function onLongPress(el: HTMLElement, cb: (target: HTMLElement) => void, selector?: string) {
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

let sheetBarTimer = 0;
let sheetLongPress: ((el: HTMLElement) => void) | null = null;
let onCloseHook: (() => void) | null = null;

export function setSheetLongPress(cb: ((el: HTMLElement) => void) | null) {
  sheetLongPress = cb;
}

export function setSheetCloseHook(cb: (() => void) | null) {
  onCloseHook = cb;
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

function paintSheetProgress() {
  const sheet = $("sheet");
  const bar = ensureSheetProgress();
  const max = sheet.scrollHeight - sheet.clientHeight;
  if (max <= 4 || !document.body.classList.contains("sheet-open")) {
    bar.classList.remove("show");
    return;
  }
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
}

export function isSheetOpen(): boolean {
  return document.body.classList.contains("sheet-open");
}

export function openSheet(html: string, onClick?: (el: HTMLElement) => void) {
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

export function closeSheet() {
  document.body.classList.remove("sheet-open");
  document.querySelector(".sheet-progress")?.classList.remove("show");
  onCloseHook?.();
}

export function initSheet() {
  $("sheet").addEventListener("scroll", paintSheetProgress, { passive: true });
  $("sheet-backdrop").addEventListener("click", closeSheet);
  onLongPress($("sheet"), (el) => sheetLongPress?.(el), "[data-url]");

  // Page scroll indicator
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
