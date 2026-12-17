import type { DetailsResponse, ScheduleResponse } from "./types";

export const store = {
  get<T>(key: string): T | null {
    try {
      const v = localStorage.getItem(key);
      return v ? (JSON.parse(v) as T) : null;
    } catch {
      return null;
    }
  },
  set(key: string, value: unknown) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch {
      /* storage unavailable or full */
    }
  },
  remove(key: string) {
    try {
      localStorage.removeItem(key);
    } catch {
      /* ignore */
    }
  },
  keys(): string[] {
    try {
      const out: string[] = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k) out.push(k);
      }
      return out;
    } catch {
      return [];
    }
  },
};

/** Keys bound to a specific pupil_id so logout / relogin never wipes them. */
const USER_KEYS = ["manual-marks", "hidden-subjects", "merged-subjects", "goal", "subject-goals", "goal-pins"];

let activePupilId: string | null = store.get<string>("active-pupil");

export function getActivePupil(): string | null {
  return activePupilId;
}

export function setActivePupil(pupilId: string | null) {
  activePupilId = pupilId;
  if (pupilId) {
    store.set("active-pupil", pupilId);
    migrateLegacyUserKeys(pupilId);
  } else {
    store.remove("active-pupil");
  }
}

/** One-time migration of pre-0.7 unprefixed user keys into `u:{pupilId}:*`. */
function migrateLegacyUserKeys(pupilId: string) {
  for (const k of USER_KEYS) {
    const scoped = `u:${pupilId}:${k}`;
    if (localStorage.getItem(scoped) !== null) continue;
    const legacy = localStorage.getItem(k);
    if (legacy !== null) {
      try {
        localStorage.setItem(scoped, legacy);
        localStorage.removeItem(k);
      } catch {
        /* ignore */
      }
    }
  }
}

export const userStore = {
  key(k: string): string {
    return activePupilId ? `u:${activePupilId}:${k}` : k;
  },
  get<T>(k: string): T | null {
    return store.get<T>(this.key(k));
  },
  set(k: string, value: unknown) {
    store.set(this.key(k), value);
  },
};

/** Clears session caches on logout while preserving device preferences and `u:{pupilId}:*` data. */
export function clearSessionStorage() {
  const keepExact = new Set([
    "mark-colors",
    "theme",
    "themes",
    "autoscroll",
    "swipes",
    "notify",
    "haptic",
    "guide-seen",
    "update-for",
    "update-check",
    "update-info",
  ]);
  for (const k of store.keys()) {
    if (keepExact.has(k) || k.startsWith("u:")) continue;
    store.remove(k);
  }
}

/** Keeps at most 12 recent non-expired `details:*` entries in localStorage. */
export const DETAILS_TTL = 30 * 60_000;
const MAX_DETAILS_CACHED = 12;

export function saveDetailsCache(weekId: string, data: DetailsResponse) {
  store.set(`details:${weekId}`, { at: Date.now(), data });
  pruneDetailsCache();
}

export function pruneDetailsCache() {
  const now = Date.now();
  const entries: { key: string; at: number }[] = [];
  for (const k of store.keys()) {
    if (!k.startsWith("details:")) continue;
    const val = store.get<{ at?: number }>(k);
    if (!val || typeof val.at !== "number" || now - val.at > DETAILS_TTL * 4) {
      store.remove(k);
    } else {
      entries.push({ key: k, at: val.at });
    }
  }
  if (entries.length > MAX_DETAILS_CACHED) {
    entries.sort((a, b) => b.at - a.at);
    for (const e of entries.slice(MAX_DETAILS_CACHED)) {
      store.remove(e.key);
    }
  }
}

/** Offline cache of up to 4 recent weeks (current + neighbours). */
interface OfflineWeekEntry {
  key: string;
  at: number;
  res: ScheduleResponse;
}
const OFFLINE_KEY = "offline-weeks";
const MAX_OFFLINE_WEEKS = 4;

export function loadOfflineWeeks(): OfflineWeekEntry[] {
  return store.get<OfflineWeekEntry[]>(OFFLINE_KEY) ?? [];
}

export function saveOfflineWeek(key: string, res: ScheduleResponse) {
  const list = loadOfflineWeeks().filter((e) => e.key !== key);
  list.unshift({ key, at: Date.now(), res });
  if (list.length > MAX_OFFLINE_WEEKS) list.length = MAX_OFFLINE_WEEKS;
  store.set(OFFLINE_KEY, list);
}
