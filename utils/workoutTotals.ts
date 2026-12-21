import { format, parseISO, startOfWeek } from "date-fns";
import type { Workout } from "@/types/interfaces/types";
import { toLocalDateString } from "./date";

type ScheduledWorkout = Pick<Workout, "id" | "user_id" | "is_completed" | "scheduled_datetime">;

/** Compare local calendar keys so DST and UTC offsets do not change day boundaries. */
export function workoutTotals(workouts: readonly ScheduledWorkout[], owner: string | undefined, today: string) {
  const totals = { weeklyTotal: 0, monthlyTotal: 0 };
  if (!owner) return totals;
  const monday = format(startOfWeek(parseISO(today), { weekStartsOn: 1 }), "yyyy-MM-dd");
  const month = today.slice(0, 7);
  const counted = new Set<string>();
  for (const workout of workouts) {
    if (workout.user_id !== owner || workout.is_completed !== 1 || counted.has(workout.id)) continue;
    const day = toLocalDateString(workout.scheduled_datetime);
    if (!day || day > today) continue;
    counted.add(workout.id);
    if (day >= monday) totals.weeklyTotal++;
    if (day.slice(0, 7) === month) totals.monthlyTotal++;
  }
  return totals;
}
