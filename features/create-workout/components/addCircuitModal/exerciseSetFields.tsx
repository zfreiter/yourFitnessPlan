import { MetricInput } from "@/components/ui/metricInput";
import { CreateCircuitForm } from "@/types/interfaces/types";
import {
  Control,
  FieldArrayWithId,
  UseFieldArrayRemove,
  Controller,
  useFieldArray,
  useWatch,
} from "react-hook-form";
import { randomUUID } from "expo-crypto";
import { View, Pressable, Text, StyleSheet } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useColorTheme } from "@/context/colorThemeContext";
import React, { useState } from "react";

interface ExerciseSetFieldsProps {
  exerciseFields: FieldArrayWithId<CreateCircuitForm, "exercises", "id">[];
  control: Control<CreateCircuitForm>;
  remove: UseFieldArrayRemove;
}

export function ExerciseSetFields({
  exerciseFields,
  control,
  remove,
}: ExerciseSetFieldsProps) {
  return (
    <View style={{ gap: 8 }}>
      {exerciseFields.map((exercise, index) => (
        <SetCircuitInputs
          key={`${exercise.id}:${index}`}
          exercise={exercise}
          exerciseIndex={index}
          control={control}
          onRemove={() => remove(index)}
        />
      ))}
    </View>
  );
}

const FIELD_LABELS = {
  reps: "Reps",
  weight: "Weight",
  time: "Time",
  distance: "Distance",
} as const;

type Unit = keyof typeof FIELD_LABELS;

interface SetCircuitInputsProps {
  exercise: FieldArrayWithId<CreateCircuitForm, "exercises", "id">;
  exerciseIndex: number;
  control: Control<CreateCircuitForm>;
  onRemove: () => void;
}

export function SetCircuitInputs({
  exercise,
  exerciseIndex,
  control,
  onRemove,
}: SetCircuitInputsProps) {
  const { theme } = useColorTheme();
  const units = exercise.validUnits ?? [];
  const [inputFieldFocused, setInputFieldFocused] = useState("");
  const setPath = `exercises.${exerciseIndex}.sets` as const;
  const { fields, append, remove } = useFieldArray({ control, name: setPath });
  const hasSet = fields.length > 0;
  const exerciseId = useWatch({ control, name: `exercises.${exerciseIndex}.id` });

  return (
    <View style={{gap: 4}}>
      <View
        style={[
          styles.row,
          {
            backgroundColor: theme.color.surface,
            borderColor: theme.color.border,
            borderWidth: 1,
            borderRadius: 8,
            paddingHorizontal: 8,
          },
        ]}
      >
        <Text
          style={[styles.exerciseName, { color: theme.color.textSecondary }]}
          numberOfLines={2}
        >
          {exercise.exercise_name}
        </Text>

        <View style={styles.inputsContainer}>
          {hasSet && units.map((unit) => (
            <Controller
              key={unit}
              control={control}
              name={`exercises.${exerciseIndex}.sets.0.${unit}`}
              render={({ field: { value, onBlur, onChange } }) => (
                <View style={styles.inputGroup}>
                  <Text
                    style={[
                      styles.fieldLabel,
                      { color: theme.color.textSecondary },
                    ]}
                  >
                    {FIELD_LABELS[unit]}
                  </Text>

                  <MetricInput unit={unit}
                    value={value?.toString() ?? ""}
                    onFocus={() => setInputFieldFocused(unit)}
                    onBlur={() => {
                      setInputFieldFocused("");
                      onBlur();
                    }}
                    onChangeText={(text) =>
                      onChange(text === "" ? undefined : Number(text))
                    }
                    keyboardType="numeric"
                    style={[
                      styles.textInput,
                      {
                        height: theme.spacing.inputHeight,
                        color: theme.color.textPrimary,
                        backgroundColor: theme.color.input,
                        borderColor:
                          inputFieldFocused === unit
                            ? theme.color.accentActive
                            : theme.color.border,
                      },
                    ]}
                  />
                </View>
              )}
            />
          ))}
        </View>
        <Pressable
          onPress={onRemove}
          accessibilityRole="button"
          accessibilityLabel={`Remove ${exercise.exercise_name}, selection ${exerciseIndex + 1}`}
          style={({ pressed }) => ({
            width: 44,
            minHeight: 44,
            alignItems: "center",
            justifyContent: "center",
            opacity: pressed ? 0.7 : 1,
          })}
        >
          <Ionicons name="trash-outline" size={20} color={theme.color.danger} />
        </Pressable>
      </View>
      <Pressable accessibilityRole="button"
        accessibilityLabel={`${hasSet ? "Remove set from" : "Add set to"} ${exercise.exercise_name}, selection ${exerciseIndex + 1}`}
        style={styles.setAction}
        onPress={() => {
          if (hasSet) remove(0);
          else append({
            id: randomUUID(), workout_exercise_id: exerciseId, set_order: 1, is_warmup: 0, is_max: 0,
            reps: units.includes("reps") ? 0 : undefined,
            weight: units.includes("weight") ? 0 : undefined,
            time: units.includes("time") ? 0 : undefined,
            distance: units.includes("distance") ? 0 : undefined,
          }, {shouldFocus: false});
        }}>
        <Text style={{color: theme.color.textPrimary}}>{hasSet ? "Remove Set" : "Add Set"}</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  setAction: {
    minHeight: 44,
    alignItems: "center",
    justifyContent: "center",
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: 8,
  },

  exerciseName: {
    flex: 1,
    fontSize: 16,
    fontWeight: "600",
    paddingRight: 16,
  },

  inputsContainer: {
    flexDirection: "row",
    gap: 12,
  },

  inputGroup: {
    width: 70,
    gap: 4,
  },

  fieldLabel: {
    fontSize: 11,
    fontWeight: "700",
    letterSpacing: 0.8,
    textAlign: "center",
  },

  textInput: {
    borderWidth: 1,
    borderRadius: 8,
    textAlign: "center",
    fontSize: 16,
  },
});
