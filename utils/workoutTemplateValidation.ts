import type { WorkoutExercise } from "@/types/interfaces/types";
import type { WorkoutTemplateContent } from "@/types/interfaces/workoutTemplate";
import { WORKOUT_TEMPLATE_VERSION } from "@/types/interfaces/workoutTemplate";
import { buildExerciseMovementBlocks } from "./exerciseOrdering";

export class WorkoutTemplateValidationError extends Error {
  constructor(readonly path: string, message: string, readonly code: "INVALID_TEMPLATE" | "UNSUPPORTED_TEMPLATE_VERSION" = "INVALID_TEMPLATE") {
    super(`${path}: ${message}`); this.name = "WorkoutTemplateValidationError";
  }
}

export function templateAssert(condition: unknown, path: string, message: string): asserts condition {
  if (!condition) throw new WorkoutTemplateValidationError(path, message);
}
export type TemplateObject = Record<string, unknown>;
export function templateObject(value: unknown, path: string): TemplateObject {
  templateAssert(value !== null && typeof value === "object" && !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null), path, "Expected a plain object");
  return value as TemplateObject;
}
export function templateArray(value: unknown, path: string): unknown[] {
  templateAssert(Array.isArray(value), path, "Expected an array");
  for (let index = 0; index < value.length; index++) templateAssert(Object.prototype.hasOwnProperty.call(value, index), `${path}[${index}]`, "Sparse arrays are not valid template data");
  return value;
}
export function templateId(value: unknown, path: string): asserts value is string {
  templateAssert(typeof value === "string" && value.trim().length > 0, path, "Expected a nonempty identifier");
}
export function templateOrder(value: unknown, path: string) {
  templateAssert(Number.isSafeInteger(value) && (value as number) >= 0, path, "Expected a nonnegative integer order");
}
function fields(row: TemplateObject, path: string, allowed: string[]) {
  for (const key of Object.keys(row)) templateAssert(allowed.includes(key), `${path}.${key}`, "Unknown field in version 1 payload");
}
function text(value: unknown, path: string, required = false) {
  if (!required && value == null) return;
  templateAssert(typeof value === "string" && (!required || value.trim().length > 0), path, "Expected text");
}
function number(value: unknown, path: string, required = false, integer = false) {
  if (!required && value == null) return;
  templateAssert(typeof value === "number" && Number.isFinite(value) && value >= 0 && (!integer || Number.isSafeInteger(value)), path, "Expected a finite nonnegative number" + (integer ? " (integer)" : ""));
}
function flag(value: unknown, path: string) { templateAssert(value === 0 || value === 1, path, "Expected 0 or 1"); }
function position(value: unknown, expected: number, path: string) {
  templateAssert(value === expected, path, `Expected canonical array order ${expected}`);
}
function strings(value: unknown, path: string, allowed?: string[]) {
  const list = templateArray(value, path);
  templateAssert(list.every(item => typeof item === "string" && (!allowed || allowed.includes(item))), path, "Invalid string list");
  if (allowed) templateAssert(new Set(list).size === list.length, path, "Duplicate units");
}

/** Validate untrusted versioned payloads without mutating or coercing them. */
export function validateWorkoutTemplateContent(value: unknown): asserts value is WorkoutTemplateContent {
  const root = templateObject(value, "template");
  if (root.version !== WORKOUT_TEMPLATE_VERSION) throw new WorkoutTemplateValidationError("template.version", "Unsupported workout template version", "UNSUPPORTED_TEMPLATE_VERSION");
  fields(root, "template", ["version", "name", "description", "workoutType", "duration", "exercises", "circuit_rounds", "cardio_entries"]);
  text(root.name, "template.name", true); text(root.description, "template.description"); number(root.duration, "template.duration");
  templateAssert(["strength", "cardio", "circuit"].includes(root.workoutType as string), "template.workoutType", "Only strength, cardio, and circuit templates are supported");
  const keys = new Set<string>();
  const key = (row: TemplateObject, path: string) => {
    templateId(row.key, `${path}.key`); templateAssert(!keys.has(row.key), `${path}.key`, "Duplicate payload entity key"); keys.add(row.key);
  };
  const rounds = new Map<string, TemplateObject>();
  templateArray(root.circuit_rounds, "template.circuit_rounds").forEach((value, index) => {
    const path = `template.circuit_rounds[${index}]`, round = templateObject(value, path);
    fields(round, path, ["key", "round_number", "rest_after_round", "notes"]); key(round, path);
    number(round.round_number, `${path}.round_number`, true, true); templateAssert((round.round_number as number) > 0, path, "Circuit repeat count must be positive");
    number(round.rest_after_round, `${path}.rest_after_round`, true); text(round.notes, `${path}.notes`);
    rounds.set(round.key as string, round);
  });
  const grouped = new Map<string, {type: unknown; circuit: unknown}>(), populated = new Set<string>();
  const graph: WorkoutExercise[] = [];
  templateArray(root.exercises, "template.exercises").forEach((value, index) => {
    const path = `template.exercises[${index}]`, exercise = templateObject(value, path);
    fields(exercise, path, ["key", "exercise_id", "exercise_name", "description", "validUnits", "musclesTargeted", "equipment", "exercise_order", "group_key", "group_type", "circuit_key", "round_number", "sets"]);
    key(exercise, path); text(exercise.exercise_name, `${path}.exercise_name`, true); text(exercise.description, `${path}.description`);
    templateAssert(exercise.exercise_id === null || (typeof exercise.exercise_id === "string" && exercise.exercise_id.trim().length > 0), `${path}.exercise_id`, "Expected a catalog ID or explicit null");
    strings(exercise.validUnits, `${path}.validUnits`, ["reps", "weight", "time", "distance"]);
    if (exercise.musclesTargeted !== undefined) strings(exercise.musclesTargeted, `${path}.musclesTargeted`);
    if (exercise.equipment !== undefined) strings(exercise.equipment, `${path}.equipment`);
    position(exercise.exercise_order, index, `${path}.exercise_order`);
    templateAssert(exercise.group_type === null || ["superset", "compound_set", "circuit"].includes(exercise.group_type as string), `${path}.group_type`, "Invalid group type");
    if (exercise.group_type === null) {
      templateAssert(exercise.group_key === null && exercise.circuit_key === null && exercise.round_number === null, path, "Standalone exercise has group or circuit references");
    } else {
      templateId(exercise.group_key, `${path}.group_key`);
      if (exercise.group_type === "circuit") {
        templateAssert(exercise.circuit_key === exercise.group_key && rounds.has(exercise.group_key), path, "Circuit references must identify the same existing circuit");
        templateAssert(exercise.round_number === rounds.get(exercise.group_key)!.round_number, path, "Circuit repeat count does not match its exercises");
        populated.add(exercise.group_key);
      } else {
        templateAssert(exercise.circuit_key === null && exercise.round_number === null && !rounds.has(exercise.group_key), path, "Paired group has a circuit reference");
      }
      const previous = grouped.get(exercise.group_key);
      templateAssert(!previous || (previous.type === exercise.group_type && previous.circuit === exercise.circuit_key), path, "Group identity has inconsistent relationships");
      grouped.set(exercise.group_key, {type: exercise.group_type, circuit: exercise.circuit_key});
    }
    templateArray(exercise.sets, `${path}.sets`).forEach((value, setIndex) => {
      const setPath = `${path}.sets[${setIndex}]`, set = templateObject(value, setPath);
      fields(set, setPath, ["key", "set_order", "reps", "weight", "time", "distance", "is_warmup", "is_max"]); key(set, setPath);
      position(set.set_order, setIndex + 1, `${setPath}.set_order`);
      for (const metric of ["reps", "weight", "time", "distance"]) number(set[metric], `${setPath}.${metric}`, false, metric === "reps");
      flag(set.is_warmup, `${setPath}.is_warmup`); flag(set.is_max, `${setPath}.is_max`);
      templateAssert(!(set.is_warmup && set.is_max), setPath, "A set cannot be both warmup and max");
    });
    // Reuse the editor's exact contiguous-group and pair-cardinality rules.
    graph.push({id: exercise.key as string, workout_id: "template", group_id: exercise.group_key,
      group_type: exercise.group_type, circuit_id: exercise.circuit_key, round_number: exercise.round_number} as WorkoutExercise);
  });
  for (const group of grouped.keys()) templateAssert(rounds.has(group) || !keys.has(group), "template.exercises", "Group key collides with an entity key");
  templateAssert([...rounds.keys()].every(id => populated.has(id)), "template.circuit_rounds", "A circuit must contain at least one exercise");
  try { buildExerciseMovementBlocks(graph); }
  catch (error) { throw new WorkoutTemplateValidationError("template.exercises", error instanceof Error ? error.message : "Invalid exercise grouping"); }

  templateArray(root.cardio_entries, "template.cardio_entries").forEach((value, index) => {
    const path = `template.cardio_entries[${index}]`, entry = templateObject(value, path);
    fields(entry, path, ["key", "activity", "mode", "duration", "distance", "calories", "heart_rate_zone", "is_finisher", "entry_order", "notes", "intervals"]); key(entry, path);
    templateAssert(["run", "sprint", "bike", "row", "swim", "jump_rope", "hike", "walk"].includes(entry.activity as string), `${path}.activity`, "Invalid cardio activity");
    templateAssert(entry.mode === "simple" || entry.mode === "intervals", `${path}.mode`, "Invalid cardio mode");
    for (const metric of ["duration", "distance", "calories"]) number(entry[metric], `${path}.${metric}`);
    templateAssert(entry.heart_rate_zone == null || ["z1", "z2", "z3", "z4", "z5"].includes(entry.heart_rate_zone as string), `${path}.heart_rate_zone`, "Invalid heart rate zone");
    flag(entry.is_finisher, `${path}.is_finisher`); position(entry.entry_order, index + 1, `${path}.entry_order`); text(entry.notes, `${path}.notes`);
    const intervals = templateArray(entry.intervals, `${path}.intervals`);
    templateAssert(entry.mode === "intervals" ? intervals.length > 0 : intervals.length === 0, `${path}.intervals`, "Intervals must match the cardio mode");
    intervals.forEach((value, intervalIndex) => {
      const intervalPath = `${path}.intervals[${intervalIndex}]`, interval = templateObject(value, intervalPath);
      fields(interval, intervalPath, ["key", "interval_order", "work_duration", "rest_duration", "distance", "calories", "notes"]); key(interval, intervalPath);
      position(interval.interval_order, intervalIndex + 1, `${intervalPath}.interval_order`);
      for (const metric of ["work_duration", "rest_duration", "distance", "calories"]) number(interval[metric], `${intervalPath}.${metric}`);
      text(interval.notes, `${intervalPath}.notes`);
    });
  });
  // Check again after cardio keys are known, including cross-entity collisions.
  for (const group of grouped.keys()) templateAssert(rounds.has(group) || !keys.has(group), "template.exercises", "Group key collides with an entity key");
}
