import { workoutTotals } from "../workoutTotals";

const completed = (id: string, scheduled_datetime: string) => ({
  id, scheduled_datetime, user_id: "owner", is_completed: 1,
});

it("counts completed workout identities by schedule, including later today and multiple workouts per day", () => {
  const today = "2026-12-20";
  const first = { ...completed("first", today + "T23:59"), completed_at: "2025-01-01T10:00" };
  const rows = [
    first, { ...first }, completed("second", today + "T09:00"), completed("third", "2026-12-19 12:00"),
    { ...first, id: "other", user_id: "other" }, { ...first, id: "scheduled", is_completed: 0 },
    { ...first, id: "invalid-flag", is_completed: 2 }, completed("future", "2026-12-21T00:00"),
    completed("invalid", "not a date"), completed("overflow", "2026-11-31T12:00"),
    completed("bad hour", "2026-12-18T25:00"),
  ];
  expect(workoutTotals([], "owner", today)).toEqual({weeklyTotal: 0, monthlyTotal: 0});
  expect(workoutTotals(rows, undefined, today)).toEqual({weeklyTotal: 0, monthlyTotal: 0});
  expect(workoutTotals(rows, "owner", today)).toEqual({weeklyTotal: 3, monthlyTotal: 3});
  expect(workoutTotals(rows, "other", today)).toEqual({weeklyTotal: 1, monthlyTotal: 1});
});

it.each([
  ["2026-12-14", "2026-12-13", 0, 1], // Sunday before Monday
  ["2026-12-20", "2026-12-14", 1, 1], // Monday through Sunday
  ["2026-12-02", "2026-11-30", 1, 0],
  ["2026-01-01", "2025-12-29", 1, 0],
  ["2026-01-01", "2025-12-28", 0, 0],
] as const)("counts %s independently for a workout on %s", (today, day, weeklyTotal, monthlyTotal) => {
  expect(workoutTotals([completed("id", day + "T00:00")], "owner", today)).toEqual({weeklyTotal, monthlyTotal});
});

it.each([
  [2026, 2, 8], // US spring transition
  [2026, 10, 1], // US autumn transition
  [2026, 11, 31],
])("uses the local calendar at both ends of %i-%i-%i", (year, month, day) => {
  const key = [year, String(month + 1).padStart(2, "0"), String(day).padStart(2, "0")].join("-");
  const morning = new Date(year, month, day, 0, 15);
  const evening = new Date(year, month, day, 23, 45);
  const tomorrow = new Date(year, month, day + 1, 0, 1);
  const rows = [morning, evening, tomorrow].map((date, i) => completed(String(i), date.toISOString()));
  expect(workoutTotals(rows, "owner", key)).toEqual({weeklyTotal: 2, monthlyTotal: 2});
  expect(workoutTotals([rows[2]], "owner", key)).toEqual({weeklyTotal: 0, monthlyTotal: 0});
});

it("treats explicit offsets and the equivalent UTC timestamp as the same local day", () => {
  const rows = [
    completed("first", "2026-12-20T21:15:00-08:00"),
    completed("second", "2026-12-21T05:15:00Z"),
    completed("third", "2026-12-21T14:15:00+09:00"),
  ];
  const local = new Date(rows[1].scheduled_datetime);
  const key = `2026-12-${local.getDate()}`;
  expect(workoutTotals(rows, "owner", key)).toEqual({weeklyTotal: 3, monthlyTotal: 3});
});
