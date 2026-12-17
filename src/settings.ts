import { invoke } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import { hiddenSubjects, lastReport, mergedSubjects, renderFinal, unhideSubject, unmergePair } from "./final";
import { iosCanNotify, notifyCfg, ntDiag, saveNotifyCfg, scheduleNotify, setIosCanNotify, setNtDiag } from "./notify";
import { autoscroll, renderSchedule, setAutoscroll, setSwipesEnabled, shownDays, swipesEnabled } from "./schedule";
import { closeSheet, openSheet } from "./sheet";
import { deleteTheme, exportThemeJson, openThemeEditor, selectTheme, themeRows } from "./themes";
import { appVersion, checkUpdate, getUpdateInfo, showUpdate } from "./update";
import {
  $,
  colorOf,
  defaultColor,
  escapeHtml,
  formatBytes,
  getHapticLevel,
  getMarkColors,
  handleError,
  haptic,
  isIOS,
  MARK_COLORS,
  native,
  setHapticLevel,
  setMarkColors,
  shortSubject,
  toast,
} from "./utils";

function repaintMarks() {
  if (shownDays) renderSchedule(shownDays, false);
  if (lastReport) renderFinal(lastReport);
}

function colorGrid(): string {
  return Array.from({ length: 10 }, (_, i) => i + 1)
    .map((m) => `<button class="color-opt mark-${colorOf(m)}" data-url="m${m}">${m}</button>`)
    .join("");
}

const openAcc = new Set<string>();
function accSection(id: string, title: string, body: string): string {
  const open = openAcc.has(id);
  return `<div class="acc">
    <button class="acc-head" data-url="acc:${id}" aria-expanded="${open}"><span>${title}</span><svg class="acc-chev" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9l6 6 6-6"/></svg></button>
    <div class="acc-body"${open ? "" : " hidden"}>${body}</div>
  </div>`;
}

export function showGuide() {
  const items: [string, string][] = [
    ["Свайпы и «Сегодня»", "Листай недели свайпом влево/вправо (можно отключить в Настройках). Если ушёл на другую неделю, внизу появится кнопка «Сегодня»."],
    ["Файлы и вложения", "Нажми на файл, чтобы открыть его. Зажми файл, чтобы поделиться им или отправить в мессенджер."],
    ["Итоги и переход к уроку", "Нажми на любую отметку в Итогах или Хронологии, чтобы сразу открыть нужный день в расписании. Внизу переключатель «Четверть / Итоговые»."],
    ["Меню предмета в Итогах", "Нажми на название предмета (или зажми его), чтобы внести свою отметку, задать свою цель, объединить с другим предметом или скрыть."],
    ["Темы, цвета и уведомления", "В настройках можно сделать, отредактировать и скопировать JSON своей темы, перекрасить отметки и включить вечернюю сводку домашки."],
  ];
  const body = items
    .map(([t, d]) => `<div class="guide-item"><div class="guide-title">${t}</div><div class="guide-desc">${d}</div></div>`)
    .join("");
  openSheet(
    `<div class="sheet-title">Как пользоваться</div>
     <p class="sheet-sub">Несколько полезных штук, которые легко не заметить. Этот гайд всегда доступен в Настройках → Обновления.</p>
     <div class="guide-list">${body}</div>
     <button class="update-go" data-url="ok">Понятно</button>`,
    () => closeSheet(),
  );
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

let cachedFilesBytes: number | null = null;

export function showSettings(keepScroll = false) {
  const top = $("sheet").scrollTop;
  if (cachedFilesBytes === null) {
    invoke<number>("attachments_cache_size")
      .then((bytes) => {
        cachedFilesBytes = bytes;
        const btn = document.getElementById("set-clear-cache");
        if (btn) btn.textContent = bytes > 0 ? `Очистить кэш файлов (${formatBytes(bytes)})` : "Кэш файлов пуст";
      })
      .catch(() => {});
  }

  const hidden = hiddenSubjects
    .map(
      (n, i) =>
        `<div class="hidden-row"><span>${escapeHtml(shortSubject(n))}</span><button class="set-btn" data-url="unhide:${i}">Вернуть</button></div>`,
    )
    .join("");
  const mergedPairs = Object.entries(mergedSubjects);
  const mergedHtml = mergedPairs
    .map(
      ([src, dst], i) =>
        `<div class="hidden-row"><span>${escapeHtml(shortSubject(src))} → ${escapeHtml(shortSubject(dst))}</span><button class="set-btn" data-url="unmerge:${i}">Разъединить</button></div>`,
    )
    .join("");

  const appearance = `<div class="det-label">Темы</div>${themeRows()}
       <button class="set-btn" data-url="theme-new" style="margin-top:8px">＋ Своя тема</button>
       <div class="det-label" style="margin-top:12px">Цвета отметок</div>
       <p class="sheet-sub">Нажми на отметку, чтобы сменить цвет</p>
       <div class="color-grid">${colorGrid()}</div>
       <button class="set-btn" data-url="reset">Сбросить цвета</button>`;

  const schedule = `<div class="set-switch"><span>Прокручивать к текущему уроку</span>
         <button class="set-btn${autoscroll ? " on" : ""}" data-url="autoscroll">${autoscroll ? "Вкл" : "Выкл"}</button></div>
       <div class="set-switch" style="margin-top:8px"><span>Свайпы между неделями</span>
         <button class="set-btn${swipesEnabled ? " on" : ""}" data-url="swipes">${swipesEnabled ? "Вкл" : "Выкл"}</button></div>`;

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

  const hapticLevel = getHapticLevel();
  const haptics = `<div class="set-switch"><span>Отклик на нажатия</span>
         <button class="set-btn${hapticLevel ? " on" : ""}" data-url="haptic">${["Выкл", "Мягкая", "Сильная"][hapticLevel]}</button></div>`;

  const hiddenSec = hidden ? `<div class="det-label">Скрытые предметы</div>${hidden}` : "";
  const mergedSec = mergedHtml ? `<div class="det-label">Объединённые предметы</div>${mergedHtml}` : "";
  const cacheLabel =
    cachedFilesBytes === null
      ? "Очистить кэш файлов"
      : cachedFilesBytes > 0
        ? `Очистить кэш файлов (${formatBytes(cachedFilesBytes)})`
        : "Кэш файлов пуст";

  const updates = `<button class="set-btn" data-url="update" id="set-update">Проверить обновления</button>
       <button class="set-btn" data-url="clear-cache" id="set-clear-cache" style="margin-top:8px">${cacheLabel}</button>
       <button class="set-btn" data-url="guide" style="margin-top:8px">Гайд по приложению</button>
       <button class="set-btn" data-url="feature" style="margin-top:8px">Запросить фичу</button>`;

  openSheet(
    `<div class="sheet-title">Настройки</div>
     ${accSection("appearance", "Внешний вид", appearance)}
     ${accSection("schedule", "Расписание", schedule)}
     ${accSection("notifications", "Уведомления", notifications)}
     ${accSection("haptics", "Вибрация", haptics)}
     ${hidden ? accSection("hidden", "Скрытые предметы", hiddenSec) : ""}
     ${mergedHtml ? accSection("merged", "Объединённые предметы", mergedSec) : ""}
     ${accSection("updates", "Обновления и кэш", updates)}
     <p class="set-version">schools.bye${appVersion ? ` · версия ${escapeHtml(appVersion)}` : ""}</p>`,
    async (el) => {
      const key = el.dataset.url!;
      if (key.startsWith("acc:")) {
        const id = key.slice(4);
        if (openAcc.has(id)) openAcc.delete(id);
        else openAcc.add(id);
        return showSettings(true);
      }
      if (key === "update") {
        const b = el as HTMLButtonElement;
        b.disabled = true;
        b.textContent = "Проверяю…";
        await checkUpdate(true);
        b.disabled = false;
        b.textContent = "Проверить обновления";
        if (getUpdateInfo()) showUpdate();
        return;
      }
      if (key === "clear-cache") {
        try {
          await invoke("clear_attachments_cache");
          cachedFilesBytes = 0;
          toast("Кэш файлов очищен");
          return showSettings(true);
        } catch (e) {
          return handleError(e);
        }
      }
      if (key === "debug") return showDebug();
      if (key === "haptic") {
        setHapticLevel((getHapticLevel() + 2) % 3);
        haptic();
        return showSettings(true);
      }
      if (key === "nt-test") {
        if (native()) {
          native()!.askNotifications();
          setNtDiag(native()!.testNotify("Проверка", "Если ты это видишь, уведомления работают"));
        } else if (isIOS) {
          setNtDiag(
            await invoke<string>("ios_test_notify", {
              title: "Проверка",
              text: "Если ты это видишь, уведомления работают",
            }).catch((e) => String(e)),
          );
          setIosCanNotify(await invoke<boolean>("ios_can_notify").catch(() => iosCanNotify));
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
              setIosCanNotify(await invoke<boolean>("ios_ask_notifications").catch(() => false));
            }
          }
        } else if (key === "nt-hw") notifyCfg.hw = !notifyCfg.hw;
        else if (key === "nt-notes") notifyCfg.notes = !notifyCfg.notes;
        saveNotifyCfg();
        scheduleNotify();
        return showSettings(true);
      }
      if (key === "guide") return showGuide();
      if (key === "feature") return void openUrl("https://github.com/Kingifix/schools-bye/issues/new/choose");
      if (key.startsWith("td:")) {
        deleteTheme(key.slice(3));
        return showSettings(true);
      }
      if (key.startsWith("te:")) {
        return openThemeEditor(key.slice(3));
      }
      if (key.startsWith("tc:")) {
        exportThemeJson(key.slice(3));
        return;
      }
      if (key.startsWith("t:")) {
        selectTheme(key.slice(2));
        return showSettings(true);
      }
      if (key === "theme-new") return openThemeEditor();
      if (key === "autoscroll") {
        setAutoscroll(!autoscroll);
        return showSettings(true);
      }
      if (key === "swipes") {
        setSwipesEnabled(!swipesEnabled);
        return showSettings(true);
      }
      if (key.startsWith("unhide:")) {
        unhideSubject(Number(key.slice(7)));
        return showSettings(true);
      }
      if (key.startsWith("unmerge:")) {
        const pair = mergedPairs[Number(key.slice(8))];
        if (pair) unmergePair(pair[0]);
        return showSettings(true);
      }
      const nextColors = { ...getMarkColors() };
      if (key === "reset") {
        setMarkColors({});
      } else {
        const m = Number(key.slice(1));
        const next = MARK_COLORS[(MARK_COLORS.indexOf(colorOf(m)) + 1) % MARK_COLORS.length];
        if (next === defaultColor(m)) delete nextColors[m];
        else nextColors[m] = next;
        setMarkColors(nextColors);
      }
      $("sheet").querySelector(".color-grid")!.innerHTML = colorGrid();
      repaintMarks();
    },
  );
  if (keepScroll) $("sheet").scrollTop = top;
}

export function initSettings() {
  $("settings-btn").addEventListener("click", () => {
    cachedFilesBytes = null;
    showSettings();
  });
  $("sheet").addEventListener("change", (e) => {
    const t = e.target as HTMLInputElement;
    if (t.id === "nt-time" && /^\d{2}:\d{2}$/.test(t.value)) {
      notifyCfg.time = t.value;
      saveNotifyCfg();
      scheduleNotify();
    }
  });
}
