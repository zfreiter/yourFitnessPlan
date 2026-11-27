import type {BaseExerciseSet, Exercise, ValidUnit} from "@/types/interfaces/types";

export const trackingUnits: readonly ValidUnit[] = ["reps", "weight", "distance", "time"];

function isCombination(value: unknown): value is ValidUnit[] {
  return Array.isArray(value) && value.length > 0 && new Set(value).size === value.length
    && value.every(unit => trackingUnits.includes(unit));
}

export function sameTrackingUnits(left: unknown, right: readonly ValidUnit[]) {
  return isCombination(left) && left.length === right.length && right.every(unit => left.includes(unit));
}

export function parseTrackingCombinations(rows: readonly unknown[]): ValidUnit[][] {
  const combinations: ValidUnit[][] = [];
  for (const row of rows) {
    if (typeof row !== "string") return [];
    const units = row.split(/\|\||\+/).map(unit => unit.trim());
    if (!isCombination(units)) return [];
    if (!combinations.some(combination => sameTrackingUnits(units, combination))) combinations.push(units);
  }
  return combinations;
}

export function catalogTrackingCombinations(exercise: Exercise | undefined): readonly ValidUnit[][] {
  // Older assembled catalog callers can still supply a single explicit combination.
  const combinations = exercise?.unitCombinations === undefined
    ? (exercise?.validUnits ? [exercise.validUnits] : []) : exercise.unitCombinations;
  return Array.isArray(combinations) && combinations.every(isCombination) ? combinations : [];
}

export function readCatalogValidUnits(value: unknown): ValidUnit[][] {
  if (isCombination(value)) return [value];
  return Array.isArray(value) && value.every(isCombination) ? value : [];
}

export function selectedTrackingUnits(exercise: Exercise, preferred?: readonly ValidUnit[]): ValidUnit[] | undefined {
  const combinations = catalogTrackingCombinations(exercise);
  return combinations.find(units => sameTrackingUnits(preferred, units))
    ?? (combinations.length === 1 ? combinations[0] : undefined);
}

export function retainTrackedValues<T extends BaseExerciseSet>(set: T, units: readonly ValidUnit[]): T {
  const retained = {...set};
  for (const unit of trackingUnits) if (!units.includes(unit)) delete retained[unit];
  return retained;
}

export class ExerciseTrackingError extends Error {}

export function assertTrackingSelection(
  name: string,
  selection: unknown,
  combinations: readonly ValidUnit[][],
  sets: readonly Partial<Record<ValidUnit, number | null>>[] = [],
) {
  const selected = combinations.find(units => sameTrackingUnits(selection, units));
  if (!selected) throw new ExerciseTrackingError(combinations.length
    ? `Choose a catalog tracking combination for ${name}.`
    : `Tracking options are unavailable for ${name}.`);
  if (sets.some(set => trackingUnits.some(unit => !selected.includes(unit) && set[unit] != null))) {
    throw new ExerciseTrackingError(`Remove set values outside the tracking combination for ${name}.`);
  }
}
