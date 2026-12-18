import { MetricInput } from "@/components/ui/metricInput";
import { CreateWorkoutForm, ExerciseSet, ValidUnit } from "@/types/interfaces/types";
import { useColorTheme } from "@/context/colorThemeContext";
import { Control, Controller, useController, useFormContext } from "react-hook-form";
import { Text, View, StyleSheet, Pressable } from "react-native";
import React from "react";
import { Ionicons } from "@expo/vector-icons";
import { nextSetType, SetTypeCycleButton } from "./setTypeCycleButton";

interface SetCardEditorProps {
  set: ExerciseSet;
  setOrder: number;
  exerciseOrder: number;
  displayLabel: string | number;
  control: Control<CreateWorkoutForm>;
  validUnits: ValidUnit[];
  onRemove?: () => void;
  templateEditing?: boolean;
}

export function SetCardEditor({
  set,
  setOrder,
  exerciseOrder,
  displayLabel,
  control,
  validUnits,
  onRemove,
  templateEditing,
}: SetCardEditorProps) {
  const { theme } = useColorTheme();
  const { getValues } = useFormContext<CreateWorkoutForm>();
  const { field: warmup } = useController({ control, name: `exercises.${exerciseOrder}.sets.${setOrder}.is_warmup` });
  const { field: max } = useController({ control, name: `exercises.${exerciseOrder}.sets.${setOrder}.is_max` });
  const activeType = warmup.value ? "Warmup" : max.value ? "Max" : "Working";
  const cycleType = () => {
    const type = nextSetType(
      getValues(`exercises.${exerciseOrder}.sets.${setOrder}.is_warmup`),
      getValues(`exercises.${exerciseOrder}.sets.${setOrder}.is_max`),
    );
    // Clear the other flag first, so observers never see two active types.
    if (type === "Warmup") {
      max.onChange(0);
      warmup.onChange(1);
    } else {
      warmup.onChange(0);
      max.onChange(type === "Max" ? 1 : 0);
    }
  };

  const visibleInputs = (["reps", "weight", "distance", "time"] as ValidUnit[])
    .filter((unit) => validUnits.includes(unit));

  return (
    <View style={[styles.row]}>
      {/* Set Number / W / M */}
      <View
        style={[
          styles.setColumn,
          {
            flexDirection: "column",
            marginVertical: "auto",
            justifyContent: "center",
            alignItems: "center",
          },
        ]}
      >
        <SetTypeCycleButton compact type={activeType} setNumber={setOrder + 1} onPress={cycleType}
          workingLabel={typeof displayLabel === "number" ? displayLabel : "S"} />
      </View>

      {/* Inputs */}
      <View style={{ flexDirection: "row", alignItems: "center", flex: templateEditing ? 1 : undefined }}>
        {visibleInputs.map((unit) => (
          <View key={unit} style={[styles.inputColumn, templateEditing && {flex: 1, width: undefined, marginRight: 4}]}>
            <Controller
              control={control}
              name={
                `exercises.${exerciseOrder}.sets.${setOrder}.${unit}` as const
              }
              render={({ field: { onChange, value } }) => {
                return (
                  <MetricInput unit={unit}
                    accessibilityLabel={templateEditing ? `Set ${setOrder + 1} ${unit}` : undefined}
                    style={[
                      styles.input,
                      {
                        color: theme.color.textPrimary,
                        borderColor: theme.color.border,
                        backgroundColor: theme.color.input,
                      },
                    ]}
                    value={value?.toString() ?? ""}
                    keyboardType="numeric"
                    onChangeText={(text) =>
                      onChange(text === "" ? 0 : Number(text))
                    }
                  />
                );
              }}
            />
          </View>
        ))}

        <Pressable
          onPress={() => onRemove?.()}
          accessibilityRole="button"
          accessibilityLabel={`Remove set ${setOrder + 1}`}
          hitSlop={8}
          style={({ pressed }) => ({
            opacity: pressed ? 0.6 : 1,
            padding: 2,
            width: 24,
          })}
        >
          <Ionicons name="trash-outline" size={17} color={theme.color.danger} />
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
    paddingVertical: 6,
  },

  setColumn: {
    width: 36,
    height: 38,
    justifyContent: "center",
    alignItems: "center",
  },

  setLabel: {
    fontSize: 15,
    fontWeight: "700",
  },

  inputColumn: {
    width: 72,
    marginRight: 10,
  },

  header: {
    fontSize: 11,
    fontWeight: "600",
    marginBottom: 4,
    textAlign: "center",
    textTransform: "capitalize",
  },

  input: {
    height: 38,
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 8,
    textAlign: "center",
    fontSize: 15,
  },
});
