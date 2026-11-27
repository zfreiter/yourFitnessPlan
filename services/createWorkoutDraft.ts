import AsyncStorage from "@react-native-async-storage/async-storage";
import type {CreateWorkoutForm, Workout} from "@/types/interfaces/types";
import {buildExerciseMovementBlocks} from "@/utils/exerciseOrdering";
import {parseScheduledDate} from "@/utils/scheduledDate";
import {validateRecoveryWorkout, type RecoveryStorage} from "./workoutRecovery";
import {CreationDraftStore} from "./creationDraftStore";

export const createWorkoutDraftKey = (ownerId: string) => `create-workout-recovery:v1:${ownerId}`;

function pick<T extends object, K extends keyof T>(value: T, keys: readonly K[]): Pick<T, K> {
  return Object.fromEntries(keys.map(key => [key, value[key]])) as Pick<T, K>;
}

// Keep only form data and preserve the editor's order and instance IDs.
export function createWorkoutDraftValues(form: CreateWorkoutForm): CreateWorkoutForm {
  return {
    ...pick(form, ["id", "name", "description", "workoutType", "scheduled_datetime", "duration", "perceived_effort", "is_completed", "completed_at"]),
    exercises: (form.exercises ?? []).map(exercise => ({
      ...pick(exercise, ["id", "workout_id", "exercise_id", "exercise_name", "description", "exercise_order", "validUnits",
        "musclesTargeted", "equipment", "group_id", "group_type", "round_number", "circuit_id"]),
      sets: exercise.sets.map(set => pick(set, ["id", "workout_exercise_id", "set_order", "reps", "weight", "time", "distance", "is_max", "is_warmup"])),
    })),
    circuit_rounds: (form.circuit_rounds ?? []).map(round => pick(round, ["id", "workout_id", "round_number", "rest_after_round", "notes"])),
    cardio_entries: (form.cardio_entries ?? []).map(entry => ({
      ...pick(entry, ["id", "workout_id", "activity", "mode", "duration", "distance", "calories", "heart_rate_avg",
        "heart_rate_zone", "is_finisher", "entry_order", "notes"]),
      intervals: entry.intervals.map(interval => pick(interval, ["id", "cardio_entry_id", "interval_order", "work_duration", "rest_duration",
        "distance", "calories", "notes"])),
    })),
  };
}

export function validateCreationForm(value: CreateWorkoutForm, ownerId: string) {
  if (!value || typeof value.id !== "string" || !value.id.trim() ||
      (value.perceived_effort != null && !["easy", "moderate", "hard"].includes(value.perceived_effort))) {
    throw new Error("Invalid creation form");
  }
  const workout = {...value, user_id: ownerId, workoutType: value.workoutType === "Select workout" ? "open" : value.workoutType} as Workout;
  validateRecoveryWorkout(workout, ownerId, workout.id);
  buildExerciseMovementBlocks(workout.exercises);
  const rounds = new Map(workout.circuit_rounds.map(round => [round.id, round]));
  if (workout.exercises.some(exercise => !exercise.exercise_name.trim() || typeof exercise.exercise_id !== "string" || !exercise.exercise_id.trim() ||
      !exercise.validUnits.length || new Set(exercise.validUnits).size !== exercise.validUnits.length ||
      (exercise.group_type === "circuit" && rounds.get(exercise.circuit_id!)?.round_number !== exercise.round_number)) ||
      workout.circuit_rounds.some(round => !Number.isSafeInteger(round.round_number) || round.round_number < 1 ||
        typeof round.rest_after_round !== "number" || round.rest_after_round < 0) ||
      workout.cardio_entries.some(entry => (entry.mode === "simple" && entry.intervals.length > 0) ||
        (entry.heart_rate_zone != null && !["z1", "z2", "z3", "z4", "z5"].includes(entry.heart_rate_zone)))) {
    throw new Error("Invalid creation form relationships or tracking");
  }
}

export class CreateWorkoutDraftStore extends CreationDraftStore<CreateWorkoutForm> {
  constructor(storage: RecoveryStorage) {
    super(storage, createWorkoutDraftKey, createWorkoutDraftValues, (value, ownerId) => {
      if (typeof value?.scheduled_datetime !== "string" || !parseScheduledDate(value.scheduled_datetime)) {
        throw new Error("Invalid Create Workout draft date");
      }
      validateCreationForm(value, ownerId);
    });
  }
}

export const createWorkoutDraftStore = new CreateWorkoutDraftStore(AsyncStorage);
