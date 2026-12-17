import { openUrl } from "@tauri-apps/plugin-opener";
import { closeSheet, openSheet, setSheetCloseHook } from "./sheet";
import { store } from "./store";
import type { Theme } from "./types";
import { $, escapeHtml, native, toast } from "./utils";

const THEME_KEYS = [
  "--background", "--foreground", "--card", "--card-2", "--muted-foreground", "--border", "--accent",
  "--red-bg", "--red-fg", "--yellow-bg", "--yellow-fg", "--green-bg", "--green-fg",
  "--danger", "--thumb", "--scrim", "--day-marker",
];

const DARK_BASE: Record<string, string> = {
  "--background": "#0a0a0a", "--foreground": "#fafafa", "--card": "#171717", "--muted-foreground": "#a1a1a1",
  "--accent": "#6ea8fe", "--red-fg": "#ff8a80", "--yellow-fg": "#ffd36e", "--green-fg": "#8fe0a0",
};
const LIGHT_BASE: Record<string, string> = {
  "--background": "#f4f4f6", "--foreground": "#17171a", "--card": "#ffffff", "--muted-foreground": "#6a6a74",
  "--accent": "#2563eb", "--red-fg": "#c62a2f", "--yellow-fg": "#9a6700", "--green-fg": "#1a7f4b",
};

export const BUILTIN_THEMES: Theme[] = [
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

export const allThemes = () => [...BUILTIN_THEMES, ...customThemes];
export const currentTheme = () => allThemes().find((t) => t.id === themeId) ?? BUILTIN_THEMES[0];
export const getThemeId = () => themeId;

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
export function applyTheme(t: Pick<Theme, "scheme" | "vars">) {
  const root = document.documentElement;
  for (const k of appliedKeys) root.style.removeProperty(k);
  const vars = { ...t.vars, "--icon-filter": t.scheme === "light" ? "none" : "invert(1)" };
  appliedKeys = Object.keys(vars);
  for (const [k, v] of Object.entries(vars)) root.style.setProperty(k, v);
  root.style.colorScheme = t.scheme;
  native()?.setLightBars(t.scheme === "light");
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", t.vars["--background"] ?? "#0f0f10");
}

export function selectTheme(id: string) {
  themeId = id;
  store.set("theme", id);
  applyTheme(currentTheme());
}

export function deleteTheme(id: string) {
  customThemes = customThemes.filter((t) => t.id !== id);
  store.set("themes", customThemes);
  if (themeId === id) selectTheme("default");
}

export function exportThemeJson(id: string) {
  const t = allThemes().find((x) => x.id === id);
  if (!t) return;
  const payload = JSON.stringify({ name: t.name, scheme: t.scheme, vars: t.vars }, null, 2);
  navigator.clipboard?.writeText(payload).then(
    () => toast(`JSON темы «${t.name}» скопирован`),
    () => toast("Не удалось скопировать"),
  );
}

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

export function themeRows(): string {
  const editSvg = `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/></svg>`;
  const copySvg = `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>`;
  return allThemes()
    .map((t) => {
      const base = t.scheme === "light" ? LIGHT_BASE : DARK_BASE;
      const dots = ["--background", "--card", "--accent", "--green-fg"]
        .map((k) => `<i style="background:${t.vars[k] ?? base[k]}"></i>`)
        .join("");
      const actions = t.builtin
        ? ""
        : `<button class="theme-act" data-url="te:${t.id}" aria-label="Изменить">${editSvg}</button>` +
          `<button class="theme-act" data-url="tc:${t.id}" aria-label="Скопировать JSON">${copySvg}</button>` +
          `<button class="theme-del" data-url="td:${t.id}" aria-label="Удалить">✕</button>`;
      return `<div class="theme-row${t.id === themeId ? " picked" : ""}" data-url="t:${t.id}">
        <span class="theme-dots">${dots}</span><span class="theme-name">${escapeHtml(t.name)}</span>${actions}</div>`;
    })
    .join("");
}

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

function saveTheme(t: Omit<Theme, "id">, editId?: string) {
  if (editId) {
    const idx = customThemes.findIndex((x) => x.id === editId);
    if (idx >= 0) {
      customThemes[idx] = { ...t, id: editId };
      store.set("themes", customThemes);
      draftActive = false;
      draftBuild = null;
      selectTheme(editId);
      closeSheet();
      toast(`Тема «${t.name}» сохранена`);
      return;
    }
  }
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
  saveTheme(t);
}

export function openThemeEditor(editId?: string) {
  const existing = editId ? customThemes.find((t) => t.id === editId) : undefined;
  const cur = existing ?? currentTheme();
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
  const importBlock = existing
    ? `<button class="set-btn" data-url="te-export" style="margin-top:8px">Скопировать JSON</button>`
    : `<div class="det-label" style="margin-top:18px">Или вставь JSON</div>
       <p class="sheet-sub">Можно попросить нейросеть сделать тему — подсказка по формату по ссылке ниже.</p>
       <textarea id="te-json" placeholder='{"name":"Моя","vars":{"--background":"#101820"}}'></textarea>
       <button class="set-btn" data-url="te-json">Добавить из JSON</button>
       <button class="set-btn" data-url="te-help" style="margin-top:8px">Как составить тему (GitHub)</button>`;
  openSheet(
    `<div class="sheet-title">${existing ? "Редактировать тему" : "Новая тема"}</div>
     <div class="theme-editor">
       <input type="text" id="te-name" placeholder="Название" maxlength="30" value="${escapeHtml(existing ? existing.name : "Моя тема")}" />
       <div class="seg">
         <button class="set-btn${scheme === "dark" ? " on" : ""}" data-url="te-dark">Тёмная</button>
         <button class="set-btn${scheme === "light" ? " on" : ""}" data-url="te-light">Светлая</button>
       </div>
       <div class="theme-fields">${fields}</div>
       <button class="set-btn" data-url="te-save">Сохранить тему</button>
       ${importBlock}
     </div>`,
    (el) => {
      const k = el.dataset.url!;
      if (k === "te-dark" || k === "te-light") {
        scheme = k === "te-light" ? "light" : "dark";
        $("sheet").querySelectorAll<HTMLElement>(".seg .set-btn").forEach((b) => b.classList.toggle("on", b === el));
        $("sheet").querySelectorAll<HTMLInputElement>('input[type="color"]').forEach((i) => (i.value = toHex(base()[i.dataset.k!])));
        draftActive = true;
        applyTheme(build());
      } else if (k === "te-save") saveTheme(build(), existing?.id);
      else if (k === "te-export" && existing) exportThemeJson(existing.id);
      else if (k === "te-json") importThemeJson($<HTMLTextAreaElement>("te-json").value);
      else if (k === "te-help") openUrl("https://github.com/Kingifix/schools-bye/blob/main/docs/THEMES.md");
    },
  );
  draftBuild = build;
}

export function initThemes() {
  applyTheme(currentTheme());
  setSheetCloseHook(() => {
    if (draftActive) {
      draftActive = false;
      draftBuild = null;
      applyTheme(currentTheme());
    }
  });
  $("sheet").addEventListener("input", (e) => {
    const t = e.target as HTMLElement;
    if (draftBuild && t.closest(".theme-editor") && (t as HTMLInputElement).type === "color") {
      draftActive = true;
      applyTheme(draftBuild());
    }
  });
}
