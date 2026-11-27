import type { Workout } from "@/types/interfaces/types";
// Full domain fixture shared by storage and React recovery regressions.
export const recoveryFixture = (type: Workout["workoutType"] = "strength", id = "workout", user = "user"): Workout => ({
  id, user_id: user, name: "Baseline", description: "Details", workoutType: type, scheduled_datetime: "2035-04-07T12:00:00.000Z", duration: 35,
  perceived_effort: "hard", is_completed: 0, completed_at: null,
  exercises: ["a", "b"].map((suffix, index) => ({id: `${id}-${suffix}`, workout_id: id, exercise_id: "catalog", exercise_name: suffix,
    description: "Movement", validUnits: ["reps", "weight", "time", "distance"], musclesTargeted: ["legs"], equipment: ["barbell"], exercise_order: index,
    group_id: type === "circuit" ? `${id}-round` : "pair", group_type: type === "circuit" ? "circuit" : "superset",
    circuit_id: type === "circuit" ? `${id}-round` : null, round_number: type === "circuit" ? 3 : null,
    sets: [{id: `${id}-${suffix}-set`, workout_exercise_id: `${id}-${suffix}`, reps: 8 + index, weight: 42.5, time: 30, distance: 1.5, set_order: 1, is_warmup: index === 0 ? 1 : 0, is_max: index === 1 ? 1 : 0}],
  })),
  circuit_rounds: type === "circuit" ? [{id: `${id}-round`, workout_id: id, round_number: 3, rest_after_round: 60, notes: "Round notes"}] : [],
  cardio_entries: [{id: `${id}-cardio`, workout_id: id, activity: "sprint", mode: "intervals", duration: 10, distance: 1.2, calories: 90,
    heart_rate_avg: 150, heart_rate_zone: "z4", is_finisher: 1, entry_order: 1, notes: "Finisher",
    intervals: [{id: `${id}-interval`, cardio_entry_id: `${id}-cardio`, interval_order: 1, work_duration: 30, rest_duration: 15, distance: 0.2, calories: 10, notes: "Fast"}]}],
});
