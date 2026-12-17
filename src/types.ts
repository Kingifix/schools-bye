export interface Lesson {
  number: number;
  subject: string;
  homework: string | null;
  mark: string | null;
  attachments_url: string | null;
}

export interface Day {
  date: string;
  day_of_week: string;
  lessons: Lesson[];
}

export interface ScheduleResponse {
  days: Day[];
  prev_week_id: string | null;
  next_week_id: string | null;
  current_week_label: string;
  week_id: string | null;
  quarter_id: string | null;
}

export interface Quarter {
  id: string;
  label: string;
  is_current: boolean;
}

export interface Attachment {
  name: string;
  download_url: string;
  size: string | null;
}

export interface DetailSection {
  key: string;
  kind: string | null;
  text: string;
  created: string | null;
  updated: string | null;
}

export interface LessonDetails {
  number: string;
  subject: string | null;
  mark: string | null;
  sections: DetailSection[];
  time_start: string | null;
  time_end: string | null;
}

export interface DetailsResponse {
  monday: string;
  days: { date: string; lessons: LessonDetails[] }[];
}

export interface NewMark {
  subject: string;
  date: string;
  value: string;
}

export interface FinalCell {
  value: string | null;
  num: number | null;
  computed: boolean;
  predicted: boolean;
  count: number;
  marks: number[];
}

export interface FinalRow {
  subject: string;
  full: string | null;
  /** Per half of the year: graded once (mark in column 2 / 4, column 1 / 3 empty). */
  halves?: [boolean, boolean];
  /** Older cached reports. */
  half?: boolean;
  quarters: FinalCell[];
  year: FinalCell;
}

export interface MarkRef {
  v: number;
  week: string;
  dom: number;
}

export interface SubjectMarks {
  subject: string;
  marks: number[];
  mark_refs?: MarkRef[];
  /** Half-year subjects: marks of the previous quarter of the same half. */
  prev: number[];
  prev_refs?: MarkRef[];
  half: boolean;
  avg: number;
}

export interface FinalReport {
  quarter_labels: string[];
  rows: FinalRow[];
  current: { index: number; label: string; subjects: SubjectMarks[] } | null;
}

export type View = { kind: "chapter"; index: number } | { kind: "final" } | { kind: "chrono" };

export interface ManualMark {
  id: string;
  subject: string;
  /** Lesson date, YYYY-MM-DD. */
  iso: string;
  number: number;
  value: number;
  /** Quarter index. */
  q: number;
  /** How many real marks of the subject came before it (keeps the order without dates). */
  pos: number;
}

export interface Item {
  v: number;
  prev?: boolean;
  manual?: string;
  week?: string;
  dom?: number;
  qIndex?: number;
}

export interface SubjView extends SubjectMarks {
  items: Item[];
  merged?: string[];
}

export type MarkColor = "red" | "yellow" | "green";

export interface Theme {
  id: string;
  name: string;
  scheme: "dark" | "light";
  vars: Record<string, string>;
  builtin?: boolean;
}

export interface UpdateInfo {
  version: string;
  notes: string;
  url: string;
  size: number;
  sha256: string;
}

export interface NotifyCfg {
  on: boolean;
  time: string;
  hw: boolean;
  notes: boolean;
}

export interface LoginResult {
  pupil_id: string;
  school_subdomain: String;
}

export interface NativeBridge {
  setLightBars(light: boolean): void;
  tick(level: number): void;
  thud(level: number): void;
  askNotifications(): void;
  canNotify(): boolean;
  openNotificationSettings(): void;
  testNotify(title: string, text: string): string;
  canExact(): boolean;
  openExactSettings(): void;
  openBatterySettings(): void;
  schedule(json: string): void;
  cancelAll(): void;
}
