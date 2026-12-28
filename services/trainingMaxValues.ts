import type { TrainingMax } from "@/types/interfaces/types";

export const exercises = ["squat_1rm", "bench_press_1rm", "deadlift_1rm", "overhead_press_1rm", "power_clean_1rm"];
export const maxColumns = "id,user_id,exercise_name,one_rep_max,tested_date,created_at";

export function validTestDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d\d-\d\d$/.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  return year > 0 && day > 0 && day <= [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
}

// Normalize the whole second separately so Postgres microseconds survive JS Date precision.
function instant(value: string) {
  const parts = /^(\d{4}-\d\d-\d\d)[T ]((?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d)(?:\.(\d{1,6}))?(Z|[+-](?:(?:0\d|1[0-3]):[0-5]\d|14:00))$/.exec(value);
  if (!parts || !validTestDate(parts[1])) return null;
  const ms = Date.parse(parts[1] + "T" + parts[2] + parts[4]);
  return Number.isFinite(ms) ? new Date(ms).toISOString().slice(0, 19) + (parts[3] ?? "").padEnd(6, "0") : null;
}

export function validMax(value: unknown, owner: string): value is TrainingMax {
  if (!value || typeof value !== "object") return false;
  const row = value as TrainingMax;
  return !!owner && row.user_id === owner && typeof row.id === "string" &&
    /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(row.id) &&
    exercises.includes(row.exercise_name) && Number.isFinite(row.one_rep_max) && row.one_rep_max > 0 &&
    (row.tested_date === null || validTestDate(row.tested_date)) &&
    typeof row.created_at === "string" && instant(row.created_at) !== null;
}

export function sameMax(a: TrainingMax, b: TrainingMax) {
  return a.id === b.id && a.user_id === b.user_id && a.exercise_name === b.exercise_name &&
    a.one_rep_max === b.one_rep_max && a.tested_date === b.tested_date && instant(a.created_at) === instant(b.created_at);
}

export function currentMaxes(rows: TrainingMax[], owner: string) {
  const latest = new Map<string, TrainingMax>();
  const rank = (row: TrainingMax) => [row.tested_date ?? "0000-00-00", instant(row.created_at), row.id].join("|");
  for (const row of rows) {
    if (!validMax(row, owner)) continue;
    const previous = latest.get(row.exercise_name);
    if (!previous || rank(row) > rank(previous)) latest.set(row.exercise_name, row);
  }
  return [...latest.values()];
}
