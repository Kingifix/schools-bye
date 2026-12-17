import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { closeSheet, openSheet } from "./sheet";
import { store } from "./store";
import type { UpdateInfo } from "./types";
import { $, escapeHtml, handleError, setBusy, toast } from "./utils";

let update: UpdateInfo | null = store.get<UpdateInfo>("update-info") ?? null;
let updating = false;
export let appVersion = "";

// Backend uses GitHub ETag (304 doesn't count against rate limit), and 30m/5m keeps traffic minimal.
export const UPDATE_CHECK_EVERY = 30 * 60_000;
export const UPDATE_REOPEN_GAP = 5 * 60_000;

export const getUpdateInfo = () => update;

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

export function renderBanner(progress?: number) {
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

export async function checkUpdate(manual = false, gap = UPDATE_CHECK_EVERY) {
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

export function showUpdate() {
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

export function initUpdate(onVisible: () => void) {
  listen<number>("update-progress", (e) => {
    if (updating) renderBanner(e.payload);
  });
  $("update-banner").addEventListener("click", showUpdate);

  let reopenTimer = 0;
  document.addEventListener("visibilitychange", () => {
    clearTimeout(reopenTimer);
    if (document.visibilityState === "visible") {
      reopenTimer = window.setTimeout(() => checkUpdate(false, UPDATE_REOPEN_GAP), 3000);
      onVisible();
    }
  });
  setInterval(() => {
    if (document.visibilityState === "visible") checkUpdate();
  }, UPDATE_CHECK_EVERY);

  invoke<string>("app_version")
    .then((v) => {
      appVersion = v;
      if (store.get<string>("update-for") !== v) {
        store.set("update-for", v);
        store.set("update-check", 0);
        store.set("update-info", null);
        update = null;
        renderBanner();
      }
    })
    .catch(() => {});
}
