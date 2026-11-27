import { Pressable, StyleSheet, Text, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import * as Crypto from "expo-crypto";
import { ReactNode, useCallback, useEffect, useRef } from "react";
import { useFieldArray, useFormContext, useWatch } from "react-hook-form";

import {
  CreateWorkoutForm,
  Exercise,
  ExerciseSet,
  ValidUnit,
  WorkoutExercise,
} from "@/types/interfaces/types";
import { useColorTheme } from "@/context/colorThemeContext";
import { SetCardEditor } from "./setCardEditor";
import { circuitColor } from "@/utils/circuitColors";
import type { ExerciseLayoutHandler } from "@/hooks/useExerciseReorderScroll";
import {catalogTrackingCombinations, sameTrackingUnits, trackingUnits} from "@/utils/exerciseTracking";
import {TrackingCombinationPicker} from "./trackingCombinationPicker";

interface ExerciseCardProps {
  exercise: WorkoutExercise;
  exerciseOrder: number;
  onDelete?: () => void;
  movementControls?: ReactNode;
  groupHeader?: ReactNode;
  circuitAccentColor?: string;
  onExerciseLayout?: ExerciseLayoutHandler;
  templateEditing?: boolean;
  catalogExercise?: Exercise;
}

export const ExerciseCard = ({
  exercise,
  exerciseOrder,
  onDelete,
  movementControls,
  groupHeader,
  circuitAccentColor,
  onExerciseLayout,
  templateEditing,
  catalogExercise,
}: ExerciseCardProps) => {
  const { theme } = useColorTheme();
  const layoutRef = useRef<View>(null);
  const registerLayoutRef = useCallback((node: View | null) => {
    layoutRef.current = node;
    onExerciseLayout?.(exercise.id, node, "ref");
  }, [exercise.id, onExerciseLayout]);

  const { control, getValues, setValue } = useFormContext<CreateWorkoutForm>();

  const { fields, append, remove } = useFieldArray({
    control,
    name: `exercises.${exerciseOrder}.sets`,
  });

  const sets = useWatch({
    control,
    name: `exercises.${exerciseOrder}.sets`,
  });

  const handleRemoveSet = (index: number) => {
    remove(index);
    (getValues(`exercises.${exerciseOrder}.sets`) ?? []).forEach((set, position) => {
      if (set.set_order !== position + 1) {
        setValue(`exercises.${exerciseOrder}.sets.${position}.set_order`, position + 1, {shouldDirty: true});
      }
    });
  };
  const combinations = templateEditing ? catalogTrackingCombinations(catalogExercise) : [];
  const validConfiguration = !templateEditing || combinations.some(units => sameTrackingUnits(exercise.validUnits, units));
  const selectedUnits: ValidUnit[] = validConfiguration ? exercise.validUnits ?? [] : [];
  const unitKey = selectedUnits.join(",");

  const previousUnitKey = useRef(unitKey);
  useEffect(() => {
    if (previousUnitKey.current === unitKey) return;
    previousUnitKey.current = unitKey;
    const allowed = unitKey.split(",");
    const currentSets = getValues(`exercises.${exerciseOrder}.sets`) ?? [];
    currentSets.forEach((set, index) => {
      trackingUnits.forEach((unit) => {
        if (!allowed.includes(unit) && set[unit] !== undefined) {
          setValue(`exercises.${exerciseOrder}.sets.${index}.${unit}`, undefined);
        }
      });
    });
  }, [unitKey, exerciseOrder, getValues, setValue]);

  const borderColor =
    exercise.group_type === "superset"
      ? "#4A90D9"
      : exercise.group_type === "compound_set"
        ? "#E8923A"
        : exercise.group_type === "circuit"
          ? circuitAccentColor ?? circuitColor(exercise.circuit_id ?? exercise.group_id ?? exercise.id, theme.color.surface)
          : theme.color.border;

  const handleAddSet = () => {
    const newSet: ExerciseSet = {
      id: Crypto.randomUUID(),
      workout_exercise_id: exercise.id,
      is_warmup: 0,
      is_max: 0,
      set_order: fields.length + 1,

      reps: selectedUnits.includes("reps") ? 0 : undefined,
      weight: selectedUnits.includes("weight") ? 0 : undefined,
      time: selectedUnits.includes("time") ? 0 : undefined,
      distance: selectedUnits.includes("distance") ? 0 : undefined,
    };

    append(newSet, {
      shouldFocus: false,
    });
  };

  const exerciseRows = templateEditing ? getValues("exercises") ?? [] : [];
  const pair = exercise.group_type === "superset" || exercise.group_type === "compound_set";
  const next = exerciseRows[exerciseOrder + 1];
  const canPair = !exercise.group_type && next && !next.group_type;
  const changePair = (type: "superset" | "compound_set" | null) => {
    const rows = getValues("exercises") ?? [];
    const current = rows[exerciseOrder];
    if (!current || current.id !== exercise.id) return;
    const indices = current.group_type === "superset" || current.group_type === "compound_set"
      ? rows.flatMap((row, index) => row.group_id === current.group_id ? [index] : [])
      : !current.group_type && rows[exerciseOrder + 1] && !rows[exerciseOrder + 1].group_type
        ? [exerciseOrder, exerciseOrder + 1] : [];
    if (indices.length !== 2) return;
    const id = type ? current.group_id ?? Crypto.randomUUID() : null;
    indices.forEach(index => {
      setValue(`exercises.${index}.group_id`, id);
      setValue(`exercises.${index}.group_type`, type, {shouldDirty: true});
    });
  };
  const option = (label: string, onPress: () => void, selected?: boolean) =>
    <Pressable key={label} accessibilityRole={selected === undefined ? "button" : "checkbox"}
      accessibilityLabel={label} accessibilityState={{checked: selected}} onPress={onPress}
      style={{paddingHorizontal: 8, minHeight: 40, justifyContent: "center", borderRadius: 6,
        borderWidth: 1, borderColor: theme.color.border, backgroundColor: selected ? theme.color.accent : theme.color.surface2}}>
      <Text style={{color: selected ? theme.color.textOnAccent : theme.color.textPrimary}}>{label}</Text>
    </Pressable>;
  const headerCellStyle = [styles.headerCell, templateEditing && {flex: 1, width: undefined, marginRight: 4}];

  let workingSetNumber = 1;

  return (
    <View
      ref={registerLayoutRef}
      collapsable={onExerciseLayout ? false : undefined}
      onLayout={onExerciseLayout ? () => {
        if (layoutRef.current) onExerciseLayout(exercise.id, layoutRef.current, "layout");
      } : undefined}
      style={[
        styles.card,
        {
          backgroundColor: theme.color.surface,
          borderColor,
        },
      ]}
    >
      {groupHeader}
      <View style={styles.row}>
        <View style={styles.left}>
          {exercise.group_type && (
            <Text
              style={[
                styles.groupLabel,
                {
                  color: borderColor,
                },
              ]}
            >
              {exercise.group_type === "superset"
                ? "Superset"
                : exercise.group_type === "compound_set"
                  ? "Compound Set"
                  : "Circuit"}
            </Text>
          )}

          <Text
            numberOfLines={1}
            ellipsizeMode="tail"
            style={[
              styles.name,
              {
                color: theme.color.textPrimary,
              },
            ]}
          >
            {exercise.exercise_name}
          </Text>
        </View>

        <View style={styles.actions}>
          {movementControls}
          {onDelete && (
            <Pressable
              onPress={onDelete}
              accessibilityRole="button"
              accessibilityLabel={`Delete ${exercise.exercise_name}`}
              style={({ pressed }) => ({
                opacity: pressed ? 0.7 : 1,
                transform: [{ scale: pressed ? 0.95 : 1 }],
                width: 44,
                minHeight: 44,
                alignItems: "center",
                justifyContent: "center",
              })}
            >
              <Ionicons name="trash-outline" size={20} color={theme.color.danger} />
            </Pressable>
          )}
        </View>
      </View>

      {templateEditing && <View style={{gap: 6, marginTop: 8}}>
        <TrackingCombinationPicker exercise={catalogExercise} name={exercise.exercise_name} selected={selectedUnits} editing
          onChange={units => {
            const current = getValues(`exercises.${exerciseOrder}`);
            if (current?.id !== exercise.id || sameTrackingUnits(current.validUnits, units)) return;
            current.sets.forEach((set, index) => {
              trackingUnits.forEach(unit => {
                if (!units.includes(unit) && set[unit] != null) {
                  setValue(`exercises.${exerciseOrder}.sets.${index}.${unit}`, undefined, {shouldDirty: true});
                }
              });
            });
            setValue(`exercises.${exerciseOrder}.validUnits`, [...units], {shouldDirty: true});
          }} />
        {(pair || canPair) && <View style={styles.options}>
          {pair ? <>
            {option(exercise.group_type === "superset" ? "Change to compound set" : "Change to superset",
              () => changePair(exercise.group_type === "superset" ? "compound_set" : "superset"))}
            {option("Ungroup exercises", () => changePair(null))}
          </> : option("Superset with next exercise", () => changePair("superset"))}
        </View>}
      </View>}

      <View style={styles.headerRow}>
        <Text
          style={[
            styles.setHeader,
            {
              color: theme.color.textSecondary,
            },
          ]}
        >
          Set
        </Text>

        <View style={[styles.headerInputs, templateEditing && {flex: 1}]}>
          {selectedUnits.includes("reps") && (
            <Text
              style={[
                headerCellStyle,
                {
                  color: theme.color.textSecondary,
                },
              ]}
            >
              Reps
            </Text>
          )}

          {selectedUnits.includes("weight") && (
            <Text
              style={[
                headerCellStyle,
                {
                  color: theme.color.textSecondary,
                },
              ]}
            >
              Wt
            </Text>
          )}

          {selectedUnits.includes("distance") && (
            <Text
              style={[
                headerCellStyle,
                {
                  color: theme.color.textSecondary,
                },
              ]}
            >
              Dist
            </Text>
          )}

          {selectedUnits.includes("time") && (
            <Text
              style={[
                headerCellStyle,
                {
                  color: theme.color.textSecondary,
                },
              ]}
            >
              Time
            </Text>
          )}
          <View style={{ width: 24 }}></View>
        </View>
      </View>

      <View style={styles.setContainer}>
        {fields.map((field, index) => {
          const set = sets?.[index];

          if (!set) return null;

          let displayLabel: string | number;

          if (set.is_warmup) {
            displayLabel = "W";
          } else if (set.is_max) {
            displayLabel = "M";
          } else {
            displayLabel = workingSetNumber;
            workingSetNumber += 1;
          }

          return (
            <SetCardEditor
              key={field.id}
              set={set}
              setOrder={index}
              exerciseOrder={exerciseOrder}
              displayLabel={displayLabel}
              control={control}
              validUnits={selectedUnits}
              templateEditing={templateEditing}
              onRemove={() => handleRemoveSet(index)}
            />
          );
        })}
      </View>

      {validConfiguration && (
        <Pressable
          accessibilityLabel={templateEditing ? `Add set to ${exercise.exercise_name}` : undefined}
          onPress={handleAddSet}
          style={({ pressed }) => [
            styles.addSetButton,
            {
              borderColor: theme.color.accent,
              backgroundColor: theme.color.accent,
              opacity: pressed ? 0.7 : 1,
              transform: [
                {
                  scale: pressed ? 0.95 : 1,
                },
              ],
            },
          ]}
        >
          <Text
            style={{
              color: theme.color.textOnAccent,
            }}
          >
            + Add Set
          </Text>
        </Pressable>
      )}
    </View>
  );
};

const styles = StyleSheet.create({
  options: {flexDirection: "row", flexWrap: "wrap", gap: 6},
  card: {
    borderWidth: 1,
    borderRadius: 10,
    padding: 12,
  },

  row: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
  },

  left: {
    flex: 1,
    minWidth: 0,
    flexShrink: 1,
    gap: 3,
  },

  actions: {
    flexDirection: "row",
    alignItems: "center",
    flexShrink: 0,
  },

  groupLabel: {
    fontSize: 10,
    fontWeight: "700",
    letterSpacing: 0.8,
    textTransform: "uppercase",
  },

  name: {
    fontSize: 16,
    fontWeight: "700",
  },

  headerRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginTop: 12,
    marginBottom: 6,
  },

  headerInputs: {
    flexDirection: "row",
    alignItems: "center",
  },

  setHeader: {
    width: 40,
    textAlign: "center",
    fontSize: 12,
    fontWeight: "700",
  },

  headerCell: {
    width: 72,
    marginRight: 10,
    textAlign: "center",
    fontSize: 12,
    fontWeight: "700",
  },

  setContainer: {
    gap: 6,
  },

  addSetButton: {
    width: "100%",
    marginTop: 8,
    paddingVertical: 8,
    borderRadius: 6,
    borderWidth: 1,
    justifyContent: "center",
    alignItems: "center",
  },
});
