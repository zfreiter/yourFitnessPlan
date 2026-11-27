import type {SQLiteDatabase} from "expo-sqlite";
import type {ValidUnit} from "@/types/interfaces/types";
import {assertTrackingSelection, ExerciseTrackingError, parseTrackingCombinations} from "@/utils/exerciseTracking";

interface TrackingSelection {
  exercise_id: string | null;
  exercise_name: string;
  validUnits: readonly string[];
  sets?: readonly Partial<Record<ValidUnit, number | null>>[];
}

export async function assertCatalogTracking(db: SQLiteDatabase, exercises: readonly TrackingSelection[]) {
  const combinationsById = new Map<string, ReturnType<typeof parseTrackingCombinations>>();
  for (const exercise of exercises) {
    const id = exercise.exercise_id;
    if (!id) throw new ExerciseTrackingError(`Tracking options are unavailable for ${exercise.exercise_name}.`);
    let combinations = combinationsById.get(id);
    if (!combinations) {
      const rows = await db.getAllAsync<{unit_combination: string | null}>(
        `SELECT combinations.unit_combination
         FROM exercise_unit_combinations combinations JOIN exercises ON exercises.id = combinations.exercise_id
         WHERE combinations.exercise_id = ? ORDER BY combinations.id`, [id],
      );
      combinations = parseTrackingCombinations(rows.map(row => row.unit_combination));
      combinationsById.set(id, combinations);
    }
    assertTrackingSelection(exercise.exercise_name, exercise.validUnits, combinations, exercise.sets);
  }
}
