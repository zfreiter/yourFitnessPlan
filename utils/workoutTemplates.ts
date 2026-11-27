import type { CreateWorkoutForm, Workout, WorkoutExercise, ExerciseSet, CircuitRound, CardioEntry, CardioInterval } from "@/types/interfaces/types";
import type { WorkoutTemplateContentV1, TemplateCopyOptions } from "@/types/interfaces/workoutTemplate";
import { WORKOUT_TEMPLATE_VERSION } from "@/types/interfaces/workoutTemplate";
import { buildExerciseMovementBlocks } from "./exerciseOrdering";
import { parseScheduledDate } from "./scheduledDate";
import { templateAssert, templateArray, templateId, templateObject, templateOrder, validateWorkoutTemplateContent, WorkoutTemplateValidationError } from "./workoutTemplateValidation";

function pick<T, K extends keyof T>(value: T, keys: readonly K[]): Pick<T, K> {
  const result = {} as Pick<T, K>;
  for (const key of keys) result[key] = value[key];
  return result;
}
function sourceRows<T extends {id: string}>(value: unknown, path: string, seen = new Set<string>()): T[] {
  return templateArray(value === undefined ? [] : value, path).map((value, index) => {
    const row = templateObject(value, `${path}[${index}]`);
    templateId(row.id, `${path}[${index}].id`);
    templateAssert(!seen.has(row.id), path, "Duplicate source record ID"); seen.add(row.id);
    return row as T;
  });
}

/** Snapshot only reusable, allowlisted values. Array sequence is authoritative;
 * legacy/gapped numeric positions become canonical positions in the payload.
 */
export function workoutToTemplateContent(source: Workout | CreateWorkoutForm): WorkoutTemplateContentV1 {
  templateObject(source, "workout"); templateId(source.id, "workout.id");
  const exercises = sourceRows<WorkoutExercise>(source.exercises, "workout.exercises");
  const rounds = sourceRows<CircuitRound>(source.circuit_rounds, "workout.circuit_rounds");
  const cardio = sourceRows<CardioEntry>(source.cardio_entries, "workout.cardio_entries");
  const circuits = new Map(rounds.map((round, index) => [round.id, `circuit:${index + 1}`]));
  const groups = new Map<string, string>(), setIds = new Set<string>(), intervalIds = new Set<string>();
  const parent = (actual: unknown, expected: string, path: string) => templateAssert(actual === expected, path, "Source record belongs to a different parent");
  try { buildExerciseMovementBlocks(exercises); }
  catch (error) { throw new WorkoutTemplateValidationError("workout.exercises", error instanceof Error ? error.message : "Invalid source grouping"); }
  let setCount = 0, intervalCount = 0;
  const content = {
    version: WORKOUT_TEMPLATE_VERSION,
    ...pick(source, ["name", "description", "workoutType", "duration"]),
    circuit_rounds: rounds.map((round, index) => {
      parent(round.workout_id, source.id, `workout.circuit_rounds[${index}].workout_id`);
      return {key: circuits.get(round.id)!, ...pick(round, ["round_number", "rest_after_round", "notes"])};
    }),
    exercises: exercises.map((exercise, index) => {
      const path = `workout.exercises[${index}]`;
      parent(exercise.workout_id, source.id, `${path}.workout_id`); templateOrder(exercise.exercise_order, `${path}.exercise_order`);
      let groupKey: string | null = null;
      if (exercise.group_id != null) {
        if (exercise.group_type === "circuit") groupKey = circuits.get(exercise.group_id) ?? `missing-circuit:${exercise.group_id}`;
        else {
          if (!groups.has(exercise.group_id)) groups.set(exercise.group_id, `group:${groups.size + 1}`);
          groupKey = groups.get(exercise.group_id)!;
        }
      }
      return {
        key: `exercise:${index + 1}`, ...pick(exercise, ["exercise_name", "description"]), exercise_id: exercise.exercise_id ?? null,
        exercise_order: index, validUnits: Array.isArray(exercise.validUnits) ? [...exercise.validUnits] : exercise.validUnits,
        musclesTargeted: exercise.musclesTargeted == null ? [] : [...templateArray(exercise.musclesTargeted, `${path}.musclesTargeted`)],
        equipment: exercise.equipment == null ? [] : [...templateArray(exercise.equipment, `${path}.equipment`)],
        group_key: groupKey, group_type: exercise.group_type ?? null,
        circuit_key: exercise.circuit_id == null ? null : circuits.get(exercise.circuit_id) ?? `missing-circuit:${exercise.circuit_id}`,
        round_number: exercise.round_number ?? null,
        sets: sourceRows<ExerciseSet>(exercise.sets, `${path}.sets`, setIds).map((set, setIndex) => {
          parent(set.workout_exercise_id, exercise.id, `${path}.sets[${setIndex}].workout_exercise_id`);
          templateOrder(set.set_order, `${path}.sets[${setIndex}].set_order`);
          return {key: `set:${++setCount}`, ...pick(set, ["reps", "weight", "time", "distance", "is_warmup", "is_max"]), set_order: setIndex + 1};
        }),
      };
    }),
    cardio_entries: cardio.map((entry, index) => {
      const path = `workout.cardio_entries[${index}]`;
      parent(entry.workout_id, source.id, `${path}.workout_id`); templateOrder(entry.entry_order, `${path}.entry_order`);
      return {key: `cardio:${index + 1}`, ...pick(entry, ["activity", "mode", "duration", "distance", "calories", "heart_rate_zone", "is_finisher", "notes"]), entry_order: index + 1,
        intervals: sourceRows<CardioInterval>(entry.intervals, `${path}.intervals`, intervalIds).map((interval, intervalIndex) => {
          parent(interval.cardio_entry_id, entry.id, `${path}.intervals[${intervalIndex}].cardio_entry_id`);
          templateOrder(interval.interval_order, `${path}.intervals[${intervalIndex}].interval_order`);
          return {key: `interval:${++intervalCount}`, ...pick(interval, ["work_duration", "rest_duration", "distance", "calories", "notes"]), interval_order: intervalIndex + 1};
        }),
      };
    }),
  };
  validateWorkoutTemplateContent(content);
  return content;
}

export interface MissingTemplateExercise {
  readonly exerciseKey: string; readonly catalogId: string | null; readonly exerciseName: string;
}
export class MissingTemplateExercisesError extends Error {
  readonly code = "MISSING_CATALOG_REFERENCES";
  constructor(readonly references: readonly MissingTemplateExercise[]) {
    super("Resolve missing exercise catalog references before applying the template."); this.name = "MissingTemplateExercisesError";
  }
}
export class WorkoutTemplateCopyError extends Error {
  constructor(readonly code: "INVALID_GENERATED_ID" | "ID_COLLISION", message: string) {
    super(message); this.name = "WorkoutTemplateCopyError";
  }
}

/** Pure form instantiation. No clock, entropy, database, auth, or UI dependency:
 * callers supply the selected date, destination identity, local catalog and UUID
 * factory. This never creates or edits a committed workout or source template.
 */
export function templateToCreateWorkoutForm(content: unknown, options: TemplateCopyOptions): CreateWorkoutForm {
  validateWorkoutTemplateContent(content);
  templateObject(options, "destination");
  templateId(options.destinationWorkoutId, "destination.workoutId");
  templateAssert(typeof options.scheduledDatetime === "string" && parseScheduledDate(options.scheduledDatetime), "destination.scheduledDatetime", "A valid selected date/time is required");
  templateAssert(typeof options.createId === "function", "destination.createId", "A fresh ID factory is required");
  templateAssert(options.availableExerciseIds && typeof options.availableExerciseIds.has === "function", "destination.availableExerciseIds", "A local catalog ID set is required");
  const missing = content.exercises.filter(exercise => exercise.exercise_id === null || !options.availableExerciseIds.has(exercise.exercise_id))
    .map(exercise => ({exerciseKey: exercise.key, catalogId: exercise.exercise_id, exerciseName: exercise.exercise_name}));
  if (missing.length) throw new MissingTemplateExercisesError(missing);

  const sourceKeys = [
    ...content.circuit_rounds.map(round => round.key),
    ...content.exercises.flatMap(exercise => [exercise.key, ...exercise.sets.map(set => set.key)]),
    ...content.cardio_entries.flatMap(entry => [entry.key, ...entry.intervals.map(interval => interval.key)]),
    ...content.exercises.flatMap(exercise => exercise.group_key ? [exercise.group_key] : []),
  ];
  const reserved = new Set([options.destinationWorkoutId, ...sourceKeys, ...content.exercises.flatMap(exercise => exercise.exercise_id ? [exercise.exercise_id] : [])]);
  const ids = new Map<string, string>();
  for (const key of new Set(sourceKeys)) {
    const id = options.createId();
    if (typeof id !== "string" || !id.trim()) throw new WorkoutTemplateCopyError("INVALID_GENERATED_ID", "ID factory returned an empty or invalid identifier");
    if (reserved.has(id)) throw new WorkoutTemplateCopyError("ID_COLLISION", "ID factory reused a destination, source, catalog, or generated identity");
    reserved.add(id); ids.set(key, id);
  }
  const id = (key: string) => ids.get(key)!;
  return {
    id: options.destinationWorkoutId, scheduled_datetime: options.scheduledDatetime,
    name: content.name, description: content.description ?? undefined, workoutType: content.workoutType, duration: content.duration ?? 0,
    is_completed: 0, completed_at: null, perceived_effort: "easy",
    exercises: content.exercises.map(exercise => ({
      id: id(exercise.key), workout_id: options.destinationWorkoutId, exercise_id: exercise.exercise_id!,
      exercise_name: exercise.exercise_name, description: exercise.description ?? undefined,
      validUnits: [...exercise.validUnits], musclesTargeted: [...(exercise.musclesTargeted ?? [])], equipment: [...(exercise.equipment ?? [])],
      exercise_order: exercise.exercise_order, group_type: exercise.group_type, group_id: exercise.group_key === null ? null : id(exercise.group_key),
      circuit_id: exercise.circuit_key === null ? null : id(exercise.circuit_key), round_number: exercise.round_number,
      sets: exercise.sets.map(set => ({id: id(set.key), workout_exercise_id: id(exercise.key), set_order: set.set_order,
        reps: set.reps ?? undefined, weight: set.weight ?? undefined, time: set.time ?? undefined, distance: set.distance ?? undefined,
        is_warmup: set.is_warmup, is_max: set.is_max})),
    })),
    circuit_rounds: content.circuit_rounds.map(round => ({id: id(round.key), workout_id: options.destinationWorkoutId,
      round_number: round.round_number, rest_after_round: round.rest_after_round, notes: round.notes ?? undefined})),
    cardio_entries: content.cardio_entries.map(entry => ({id: id(entry.key), workout_id: options.destinationWorkoutId,
      ...pick(entry, ["activity", "mode", "duration", "distance", "calories", "heart_rate_zone", "is_finisher", "entry_order", "notes"]),
      heart_rate_avg: null,
      intervals: entry.intervals.map(interval => ({id: id(interval.key), cardio_entry_id: id(entry.key), interval_order: interval.interval_order,
        work_duration: interval.work_duration ?? undefined, rest_duration: interval.rest_duration ?? undefined,
        distance: interval.distance ?? undefined, calories: interval.calories ?? undefined, notes: interval.notes ?? undefined})),
    })),
  };
}
