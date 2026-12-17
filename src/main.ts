import { invoke } from "@tauri-apps/api/core";
import { initChrono, resetChrono, showChrono } from "./chrono";
import { initFinal, invalidateFinalCache, loadFinalUserState, manualMarks, resetFinalState, showFinal } from "./final";
import { renderGoalButton } from "./goals";
import { resetNotifyOnLogout, scheduleNotify } from "./notify";
import {
  bindScheduleCallbacks,
  clearDetailsCacheMemory,
  fetchWeek,
  goToday,
  initSchedule,
  openChapter,
  resetNewMarksState,
} from "./schedule";
import { closeSheet, initSheet, isSheetOpen } from "./sheet";
import {
  currentIsLanding,
  currentQuarterId,
  currentWeekId,
  hydrateOfflineCache,
  initMenu,
  isMenuOpen,
  renderMenu,
  resetNavState,
  setView,
  toggleMenu,
  view,
} from "./state";
import { clearSessionStorage, pruneDetailsCache, setActivePupil, store } from "./store";
import { initThemes } from "./themes";
import type { LoginResult } from "./types";
import { checkUpdate, initUpdate, renderBanner, UPDATE_REOPEN_GAP } from "./update";
import { initSettings, showGuide } from "./settings";
import { $, clearAliases, haptic, isIOS, setLoginHandler } from "./utils";

function showLogin(message = "") {
  $("login-error").textContent = message;
  $("login-modal").classList.remove("hidden");
}

function startApp() {
  pruneDetailsCache();
  hydrateOfflineCache();
  loadFinalUserState();
  setView({ kind: "chapter", index: -1 });
  fetchWeek(null, null, { scrollToToday: true });
  renderBanner();
  if (!store.get<boolean>("guide-seen")) {
    store.set("guide-seen", true);
    setTimeout(() => showGuide(), 450);
  }
  setTimeout(() => checkUpdate(false, UPDATE_REOPEN_GAP), 3000);
  setTimeout(scheduleNotify, 8000);
}

// Android system back button / swipe-back handler
(window as unknown as { __onBack?: () => boolean }).__onBack = () => {
  if (isSheetOpen()) {
    closeSheet();
    return true;
  }
  if (isMenuOpen()) {
    toggleMenu(false);
    return true;
  }
  if (view.kind !== "chapter") {
    goToday();
    return true;
  }
  return false;
};

setLoginHandler(showLogin);
initThemes();
initSheet();
initMenu({ openChapter, showFinal, showChrono });
bindScheduleCallbacks({
  getManualMarks: () => manualMarks,
  onMarksChanged: () => {
    invalidateFinalCache();
    if (view.kind === "final") void showFinal(false);
  },
});
initSchedule();
initFinal();
initChrono();
initSettings();
initUpdate(() => setTimeout(scheduleNotify, 10_000));

// Pull-to-refresh for Schedule and Final views
{
  const ptr = $("ptr");
  const icon = ptr.querySelector("img")!;
  const THRESHOLD = 58;
  let startX = 0;
  let startY = 0;
  let pulling = false;
  let ready = false;
  let pull = 0;

  const hidePtr = () => {
    ptr.classList.remove("dragging", "show", "refreshing");
    ptr.style.transform = "translate(-50%, 0)";
    icon.style.transform = "";
  };

  document.addEventListener(
    "touchstart",
    (e) => {
      if (isSheetOpen() || isMenuOpen()) return;
      if (view.kind !== "chapter" && view.kind !== "final") return;
      if (window.scrollY > 2 || e.touches.length !== 1) return;
      startX = e.touches[0].clientX;
      startY = e.touches[0].clientY;
      pulling = true;
      ready = false;
      pull = 0;
    },
    { passive: true },
  );

  document.addEventListener(
    "touchmove",
    (e) => {
      if (!pulling || e.touches.length !== 1) return;
      const dy = e.touches[0].clientY - startY;
      const dx = e.touches[0].clientX - startX;
      if (dy <= 0 || window.scrollY > 2) {
        if (pull > 0) {
          pull = 0;
          hidePtr();
        }
        return;
      }
      if (pull === 0 && dy < Math.abs(dx) * 1.4) {
        pulling = false;
        return;
      }
      pull = Math.min(88, dy * 0.48);
      ptr.classList.add("dragging", "show");
      ptr.style.transform = `translate(-50%, ${pull}px)`;
      icon.style.transform = `rotate(${Math.min(360, pull * 4.5)}deg)`;
      const nowReady = pull >= THRESHOLD;
      if (nowReady && !ready) haptic("tick");
      ready = nowReady;
    },
    { passive: true },
  );

  const finishPull = () => {
    if (!pulling) return;
    pulling = false;
    hidePtr();
    if (!ready) return;
    if (view.kind === "chapter") {
      void fetchWeek(currentQuarterId, currentIsLanding ? null : currentWeekId, { keepScroll: true, force: true });
    } else if (view.kind === "final") {
      void showFinal(true);
    }
  };

  document.addEventListener("touchend", finishPull, { passive: true });
  document.addEventListener("touchcancel", () => {
    pulling = false;
    hidePtr();
  });
}

// iOS edge-swipe back (from left or right edge) to close sheets/menus or leave Chronology / Final
if (isIOS) {
  let edgeSide: "left" | "right" | null = null;
  let sx = 0;
  let sy = 0;
  document.addEventListener(
    "touchstart",
    (e) => {
      if (e.touches.length !== 1) return;
      const x = e.touches[0].clientX;
      const w = window.innerWidth;
      if (x <= 24) edgeSide = "left";
      else if (x >= w - 24) edgeSide = "right";
      else edgeSide = null;
      sx = x;
      sy = e.touches[0].clientY;
    },
    { passive: true },
  );
  document.addEventListener(
    "touchend",
    (e) => {
      if (!edgeSide || !e.changedTouches.length) return;
      const dx = e.changedTouches[0].clientX - sx;
      const dy = e.changedTouches[0].clientY - sy;
      const side = edgeSide;
      edgeSide = null;
      if (Math.abs(dx) < 60 || Math.abs(dx) < Math.abs(dy) * 1.6) return;
      if ((side === "left" && dx > 0) || (side === "right" && dx < 0)) {
        const handled = (window as unknown as { __onBack?: () => boolean }).__onBack?.();
        if (handled) haptic("tick");
      }
    },
    { passive: true },
  );
  document.addEventListener("touchcancel", () => (edgeSide = null));
}

$("login-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const user = $<HTMLInputElement>("login-username");
  const pass = $<HTMLInputElement>("login-password");
  const btn = $<HTMLButtonElement>("login-submit");
  $("login-error").textContent = "";
  btn.disabled = true;
  try {
    const res = await invoke<LoginResult>("login", { username: user.value, password: pass.value });
    pass.value = "";
    setActivePupil(res.pupil_id);
    clearDetailsCacheMemory();
    resetNewMarksState();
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
  clearSessionStorage();
  setActivePupil(null);
  resetNotifyOnLogout();
  resetNavState();
  resetFinalState();
  resetChrono();
  clearDetailsCacheMemory();
  resetNewMarksState();
  clearAliases();
  $("schedule").innerHTML = "";
  showLogin();
});

window.addEventListener("DOMContentLoaded", async () => {
  renderMenu();
  renderGoalButton();
  let pupilId: string | null = null;
  try {
    pupilId = await invoke<string | null>("restore_session");
  } catch (e) {
    console.error(e);
  }
  if (pupilId) {
    setActivePupil(pupilId);
    startApp();
  } else {
    showLogin();
  }
});
