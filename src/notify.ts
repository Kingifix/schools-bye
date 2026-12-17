import { invoke } from "@tauri-apps/api/core";
import { findLessonDetails, loadDetails, noteLabel } from "./schedule";
import { getWeekData } from "./state";
import { store } from "./store";
import type { NotifyCfg } from "./types";
import { isIOS, isoAddDays, isoOfDay, MONTHS_GEN, native, pad2, shortSubject } from "./utils";

export let notifyCfg: NotifyCfg = store.get<NotifyCfg>("notify") ?? { on: false, time: "18:00", hw: true, notes: true };
export let ntDiag = "";
export let iosCanNotify = true;

export function setNtDiag(v: string) {
  ntDiag = v;
}

export function setIosCanNotify(v: boolean) {
  iosCanNotify = v;
}

export function saveNotifyCfg() {
  store.set("notify", notifyCfg);
}

let notifyTimer = 0;

export function scheduleNotify() {
  clearTimeout(notifyTimer);
  notifyTimer = window.setTimeout(buildNotifications, 600);
}

export function cancelAllNotifications() {
  const n = native();
  if (n) n.cancelAll();
  else if (isIOS) void invoke("ios_cancel_notify").catch(() => {});
}

export function resetNotifyOnLogout() {
  cancelAllNotifications();
  notifyCfg = { ...notifyCfg, on: false };
  saveNotifyCfg();
}

export async function buildNotifications() {
  const n = native();
  if (!n && !isIOS) return;
  if (!notifyCfg.on || (!notifyCfg.hw && !notifyCfg.notes)) {
    cancelAllNotifications();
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
      if (notifyCfg.hw && target.hw.length) parts.push("Д/з:\n" + target.hw.join("\n"));
      if (notifyCfg.notes && target.notes.length) parts.push("Важно:\n" + target.notes.join("\n"));
      if (!parts.length) continue;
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
