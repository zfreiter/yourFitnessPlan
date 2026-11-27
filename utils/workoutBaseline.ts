import type { Workout } from "@/types/interfaces/types";

export class WorkoutConflictError extends Error {
  readonly code = "WORKOUT_CONFLICT" as const;
  constructor() {
    super("This workout changed since you opened it. Your edits are still here. Review the newer workout before saving.");
    this.name = "WorkoutConflictError";
  }
}

// Compare domain columns, not RHF metadata or object key order. Preserve both
// row sequence and ordering columns (legacy order columns can have ties).
// Null and undefined
// represent the same absent optional SQL value; zero and empty strings do not.
function fields<T>(record: T, keys: readonly (keyof T)[]) {
  return keys.map(key => record[key] ?? null);
}
function records<T extends { id: string }>(rows: T[], project: (row: T) => unknown) {
  if (!Array.isArray(rows)) throw new WorkoutConflictError();
  return rows.map(project);
}

export function workoutBaselineSnapshot(workout: Workout): string {
  if (!workout) throw new WorkoutConflictError();
  return JSON.stringify([
    fields(workout, ["id", "user_id", "name", "description", "workoutType", "scheduled_datetime", "duration", "perceived_effort", "is_completed", "completed_at"]),
    records(workout.exercises, exercise => [
      fields(exercise, ["id", "workout_id", "exercise_id", "exercise_name", "validUnits", "musclesTargeted", "equipment", "description", "exercise_order", "group_id", "group_type", "round_number", "circuit_id"]),
      records(exercise.sets, set => fields(set, ["id", "workout_exercise_id", "reps", "weight", "time", "distance", "is_warmup", "is_max", "set_order"])),
    ]),
    records(workout.circuit_rounds, round => fields(round, ["id", "workout_id", "round_number", "rest_after_round", "notes"])),
    records(workout.cardio_entries, entry => [
      fields(entry, ["id", "workout_id", "activity", "mode", "duration", "distance", "calories", "heart_rate_avg", "heart_rate_zone", "is_finisher", "entry_order", "notes"]),
      records(entry.intervals, interval => fields(interval, ["id", "cardio_entry_id", "interval_order", "work_duration", "rest_duration", "distance", "calories", "notes"])),
    ]),
  ]);
}
