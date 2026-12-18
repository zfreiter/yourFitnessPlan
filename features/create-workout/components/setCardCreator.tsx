import { MetricInput } from "@/components/ui/metricInput";
import { View, Text, Pressable, StyleSheet } from "react-native";
import { useColorTheme } from "@/context/colorThemeContext";
import { useController, useFormContext } from "react-hook-form";
import { AddExerciseForm, ValidUnit } from "@/types/interfaces/types";
import Ionicons from "@expo/vector-icons/Ionicons";
import { nextSetType, SetTypeCycleButton } from "./setTypeCycleButton";

interface SetCardCreatorProps {
  exerciseIndex: number;
  setIndex: number;
  validUnits: ValidUnit[];
  onRemove?: () => void;
}

const UNIT_LABELS: Record<ValidUnit, string> = {
  reps: "REPS",
  weight: "WEIGHT",
  distance: "DISTANCE",
  time: "TIME",
};

const UNIT_KEYBOARD: Record<ValidUnit, "numeric" | "decimal-pad"> = {
  reps: "numeric",
  weight: "decimal-pad",
  distance: "decimal-pad",
  time: "decimal-pad",
};

//
export const SetCardCreator = ({
  exerciseIndex,
  setIndex,
  validUnits,
  onRemove,
}: SetCardCreatorProps) => {
  const { theme } = useColorTheme();
  const { control, watch, setValue, getValues } = useFormContext<AddExerciseForm>();

  const { field: warmup } = useController({ control, name: `exercises.${exerciseIndex}.sets.${setIndex}.is_warmup` });
  const { field: max } = useController({ control, name: `exercises.${exerciseIndex}.sets.${setIndex}.is_max` });

  const activeType = warmup.value ? "Warmup" : max.value ? "Max" : "Working";

  const handleTypePress = () => {
    const type = nextSetType(
      getValues(`exercises.${exerciseIndex}.sets.${setIndex}.is_warmup`),
      getValues(`exercises.${exerciseIndex}.sets.${setIndex}.is_max`),
    );
    if (type === "Warmup") {
      max.onChange(0);
      warmup.onChange(1);
    } else {
      warmup.onChange(0);
      max.onChange(type === "Max" ? 1 : 0);
    }
  };

  return (
    <View
      style={[
        styles.card,
        {
          backgroundColor: theme.color.surface,
          borderColor: theme.color.border,
        },
      ]}
    >
      {/* Set Number + Delete */}
      <View style={styles.header}>
        <Text style={[styles.setNumber, { color: theme.color.textSecondary }]}>
          SET {setIndex + 1}
        </Text>
        <Pressable onPress={onRemove} hitSlop={8}>
          <Ionicons name="close" size={16} color={theme.color.danger} />
        </Pressable>
      </View>

      {/* Set Type Selector */}
      <View style={styles.typeRow}>
        <SetTypeCycleButton type={activeType} setNumber={setIndex + 1} onPress={handleTypePress} />
      </View>

      {/* Dynamic Unit Inputs */}
      <View style={styles.valuesRow}>
        {validUnits.map((unit) => {
          const fieldKey = unit;
          const value = watch(
            `exercises.${exerciseIndex}.sets.${setIndex}.${fieldKey}`,
          );

          return (
            <View key={unit} style={styles.valueField}>
              <Text
                style={[
                  styles.valueLabel,
                  { color: theme.color.textSecondary },
                ]}
              >
                {UNIT_LABELS[unit] ?? unit.toUpperCase()}
              </Text>
              <MetricInput unit={unit}
                style={[
                  styles.valueInput,
                  {
                    backgroundColor: theme.color.input,
                    borderColor: theme.color.border,
                    color: theme.color.textPrimary,
                  },
                ]}
                keyboardType={UNIT_KEYBOARD[unit] ?? "decimal-pad"}
                placeholder="-"
                placeholderTextColor={theme.color.textSecondary}
                value={unit === "weight" ? (value?.toString() ?? "") : value ? value.toString() : ""}
                onChangeText={(val) =>
                  setValue(
                    `exercises.${exerciseIndex}.sets.${setIndex}.${fieldKey}`,
                    val === "" ? undefined : Number(val),
                  )
                }
              />
            </View>
          );
        })}
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  card: {
    borderWidth: 1,
    borderRadius: 8,
    padding: 10,
    gap: 10,
  },
  header: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
  },
  setNumber: {
    fontSize: 11,
    fontWeight: "700",
    letterSpacing: 0.8,
  },
  typeRow: {
    flexDirection: "row",
    gap: 6,
  },
  valuesRow: {
    flexDirection: "row",
    gap: 10,
  },
  valueField: {
    flex: 1,
    gap: 4,
  },
  valueLabel: {
    fontSize: 10,
    fontWeight: "700",
    letterSpacing: 0.8,
  },
  valueInput: {
    height: 36,
    borderWidth: 1,
    borderRadius: 6,
    textAlign: "center",
    fontSize: 14,
  },
});
