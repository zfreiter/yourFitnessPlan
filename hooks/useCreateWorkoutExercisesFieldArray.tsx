import { CreateWorkoutForm } from "@/types/interfaces/types";
import { buildExerciseMovementBlocks, moveExerciseBlock } from "@/utils/exerciseOrdering";
import { useFieldArray, useFormContext, UseFieldArrayAppend, UseFieldArrayRemove } from "react-hook-form";

export function useWorkoutExercisesFieldArray() {
  const { control, getValues, setValue } = useFormContext<CreateWorkoutForm>();

  const fieldArray = useFieldArray({
    control,
    name: "exercises",
  });

  // Keep numeric positions current without replacing rows or RHF rendering keys.
  // Relationship validation belongs to the complete-list persistence boundary;
  // a pair may be appended in two calls by the existing strength modal.
  const normalizePositions = () => {
    (getValues("exercises") ?? []).forEach((exercise, index) => {
      if (exercise.exercise_order !== index) {
        setValue(`exercises.${index}.exercise_order`, index, { shouldDirty: true });
      }
    });
  };
  const append: UseFieldArrayAppend<CreateWorkoutForm, "exercises"> = (value, options) => {
    normalizePositions();
    const start = (getValues("exercises") ?? []).length;
    const additions = (Array.isArray(value) ? value : [value]).map((exercise, index) => ({
      ...exercise, exercise_order: start + index,
    }));
    fieldArray.append(additions, options);
  };
  const remove: UseFieldArrayRemove = index => {
    fieldArray.remove(index);
    normalizePositions();
  };
  const removeTemplateExercise = (index: number) => {
    const exercises = getValues("exercises") ?? [];
    const exercise = exercises[index];
    if (exercise?.group_type === "superset" || exercise?.group_type === "compound_set") {
      const partner = exercises.findIndex((row, position) => position !== index && row.group_id === exercise.group_id);
      if (partner >= 0) {
        setValue(`exercises.${partner}.group_id`, null);
        setValue(`exercises.${partner}.group_type`, null);
      }
    }
    remove(index);
  };
  const moveCircuitMember = (index: number, direction: "up" | "down") => {
    const exercises = getValues("exercises") ?? [];
    const target = index + (direction === "up" ? -1 : 1);
    const exercise = exercises[index];
    if (!exercise?.circuit_id || exercises[target]?.circuit_id !== exercise.circuit_id) return;
    fieldArray.move(index, target);
    normalizePositions();
    return exercise.id;
  };
  const appendToCircuit: UseFieldArrayAppend<CreateWorkoutForm, "exercises"> = (value, options) => {
    const additions = Array.isArray(value) ? value : [value];
    if (!additions.length) return;
    const exercises = getValues("exercises") ?? [];
    const last = exercises.reduce((position, exercise, index) => exercise.circuit_id === additions[0].circuit_id ? index : position, -1);
    if (last === -1) append(value, options);
    else {
      fieldArray.insert(last + 1, additions, options);
      normalizePositions();
    }
  };
  const moveBlock = (blockIndex: number, direction: "up" | "down", circuit?: boolean) => {
    const current = getValues("exercises") ?? [];
    const blocks = buildExerciseMovementBlocks(current);
    const target = blockIndex + (direction === "up" ? -1 : 1);
    if (!blocks[blockIndex] || !blocks[target]) return;
    if (circuit !== undefined && ((blocks[blockIndex].type === "circuit") !== circuit ||
        (blocks[target].type === "circuit") !== circuit)) return;
    const desired = moveExerciseBlock(current, blockIndex, direction);
    // Move existing rows rather than replacing values, so RHF keeps its keys and
    // nested set data. Track positions locally across multi-member block moves.
    const ids = current.map(exercise => exercise.id);
    desired.forEach((exercise, index) => {
      const from = ids.indexOf(exercise.id);
      if (from !== index) {
        fieldArray.move(from, index);
        ids.splice(index, 0, ids.splice(from, 1)[0]);
      }
    });
    normalizePositions();
    return blocks[blockIndex].exercises[0].id;
  };
  const moveStrengthBlock = (blockIndex: number, direction: "up" | "down") => moveBlock(blockIndex, direction, false);
  const moveCircuitBlock = (blockIndex: number, direction: "up" | "down") => moveBlock(blockIndex, direction, true);
  return { ...fieldArray, append, remove, removeTemplateExercise, appendToCircuit, moveCircuitMember, moveStrengthBlock, moveCircuitBlock, moveBlock };
}
