import type { CardioActivity, CardioMode, ExerciseGroupType, HeartRateZone, ValidUnit } from "./types";

export const WORKOUT_TEMPLATE_VERSION = 1 as const;
export type TemplateWorkoutType = "strength" | "cardio" | "circuit";

// Keys belong to one payload, not to workout tables. No persisted workout,
// owner, scheduling, completion, performance-history, or sync identity is stored.
export interface TemplateSetV1 {
  readonly key: string;
  readonly set_order: number;
  readonly reps?: number | null;
  readonly weight?: number | null;
  readonly time?: number | null;
  readonly distance?: number | null;
  readonly is_warmup: 0 | 1;
  readonly is_max: 0 | 1;
}

export interface TemplateExerciseV1 {
  readonly key: string;
  readonly exercise_id: string | null;
  readonly exercise_name: string;
  readonly description?: string | null;
  readonly validUnits: readonly ValidUnit[];
  readonly musclesTargeted?: readonly string[];
  readonly equipment?: readonly string[];
  readonly exercise_order: number;
  readonly group_key: string | null;
  readonly group_type: ExerciseGroupType | null;
  readonly circuit_key: string | null;
  readonly round_number: number | null;
  readonly sets: readonly TemplateSetV1[];
}

export interface TemplateCircuitRoundV1 {
  readonly key: string;
  /** Repeat count, not the circuit's position in the array. */
  readonly round_number: number;
  readonly rest_after_round: number;
  readonly notes?: string | null;
}

export interface TemplateCardioIntervalV1 {
  readonly key: string;
  readonly interval_order: number;
  readonly work_duration?: number | null;
  readonly rest_duration?: number | null;
  readonly distance?: number | null;
  readonly calories?: number | null;
  readonly notes?: string | null;
}

export interface TemplateCardioEntryV1 {
  readonly key: string;
  readonly activity: CardioActivity;
  readonly mode: CardioMode;
  readonly duration?: number | null;
  readonly distance?: number | null;
  readonly calories?: number | null;
  readonly heart_rate_zone?: HeartRateZone | null;
  readonly is_finisher: 0 | 1;
  readonly entry_order: number;
  readonly notes?: string | null;
  readonly intervals: readonly TemplateCardioIntervalV1[];
}

export interface WorkoutTemplateContentV1 {
  readonly version: typeof WORKOUT_TEMPLATE_VERSION;
  readonly name: string;
  readonly description?: string | null;
  readonly workoutType: TemplateWorkoutType;
  readonly duration?: number | null;
  readonly exercises: readonly TemplateExerciseV1[];
  readonly circuit_rounds: readonly TemplateCircuitRoundV1[];
  readonly cardio_entries: readonly TemplateCardioEntryV1[];
}

// Extend this discriminated union only when a migration is explicitly defined.
export type WorkoutTemplateContent = WorkoutTemplateContentV1;

export interface TemplateCopyOptions {
  readonly destinationWorkoutId: string;
  readonly scheduledDatetime: string;
  /** Authoritative snapshot of the caller's locally available exercise IDs. */
  readonly availableExerciseIds: ReadonlySet<string>;
  /** Caller supplies a globally fresh ID factory, normally Crypto.randomUUID. */
  readonly createId: () => string;
}
