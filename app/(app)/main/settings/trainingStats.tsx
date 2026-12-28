import { MetricInput } from "@/components/ui/metricInput";
import React, { useState, useEffect, useRef } from "react";
import {
  View,
  Text,
  Pressable,
  ScrollView,
  Platform,
  StyleSheet,
} from "react-native";
import RepMaxModal from "@/features/settings/trainingStats/repMaxModal";
import { useForm, Controller } from "react-hook-form";
import { useColorTheme } from "@/context/colorThemeContext";
import DateTimePicker from "@react-native-community/datetimepicker";
import { useMaxLift } from "@/context/maxLiftContext";
import { validTestDate } from "@/services/trainingMaxValues";
import { format } from "date-fns";
import { useWeightRounding } from "@/hooks/useWeightRounding";
import { useUserPreference } from "@/context/userPreferenceContext";
import {
  unitConversion,
  weightConversion,
} from "@/utils/unitSystemConversions";
import { useUnits } from "@/hooks/useUnits";

interface TrainingStatsForm {
  squat_1rm: string | null;
  bench_press_1rm: string | null;
  deadlift_1rm: string | null;
  overhead_press_1rm: string | null;
  power_clean_1rm: string | null;
  squat_tested_date: string | null;
  bench_press_tested_date: string | null;
  deadlift_tested_date: string | null;
  overhead_press_tested_date: string | null;
  power_clean_tested_date: string | null;
}

export const calculate1RM = (
  weight: number,
  reps: number,
  formula: "epley" | "brzycki" | "lombardi",
): number => {
  if (reps === 1) return weight;
  switch (formula) {
    case "epley":
      return weight * (1 + reps / 30);
    case "brzycki":
      return weight * (36 / (37 - reps));
    case "lombardi":
      return weight * Math.pow(reps, 0.1);
    default:
      return weight;
  }
};

export default function TrainingStatsForm() {
  const { sessionKey } = useMaxLift();
  const { userPreferences } = useUserPreference();
  return <TrainingStatsEditor key={sessionKey + ":" + userPreferences?.user_id} />;
}

function TrainingStatsEditor() {
  const [focusedField, setFocusedField] = useState<string | null>(null);
  const [showDatePicker, setShowDatePicker] = useState<string | null>(null);
  const [showModal, setShowModal] = useState(false);
  const [reps, setReps] = useState(0);
  const [weight, setWeight] = useState(0);
  const [oneRepMax, setOneRepMax] = useState<number | null>(null);
  const { userPreferences } = useUserPreference();
  const { exerciseMaxes, isMaxLiftLoading, insertMaxLifts } = useMaxLift();
  const { theme } = useColorTheme();
  const { convertToMetricWeight, convertToUSWeight } =
    useUnits();

  const {
    control,
    setValue,
    getValues,
    reset,
    formState: { isDirty },
  } = useForm<TrainingStatsForm>({
    defaultValues: {
      squat_1rm: null,
      bench_press_1rm: null,
      deadlift_1rm: null,
      overhead_press_1rm: null,
      power_clean_1rm: null,
      squat_tested_date: null,
      bench_press_tested_date: null,
      deadlift_tested_date: null,
      overhead_press_tested_date: null,
      power_clean_tested_date: null,
    },
  });

  const [calculateRepMax, setCalculateRepMax] = useState<
    | { name: ""; label: "" }
    | { name: "squat_1rm"; label: "Squat 1RM" }
    | { name: "bench_press_1rm"; label: "Bench Press 1RM" }
    | { name: "deadlift_1rm"; label: "Deadlift 1RM" }
    | { name: "overhead_press_1rm"; label: "Overhead Press 1RM" }
    | { name: "power_clean_1rm"; label: "Power Clean 1RM" }
  >({ name: "", label: "" });

  const liftInputs = [
    { name: "squat_1rm", label: "Squat 1RM", dateName: "squat_tested_date" },
    {
      name: "bench_press_1rm",
      label: "Bench Press 1RM",
      dateName: "bench_press_tested_date",
    },
    {
      name: "deadlift_1rm",
      label: "Deadlift 1RM",
      dateName: "deadlift_tested_date",
    },
    {
      name: "overhead_press_1rm",
      label: "Overhead Press 1RM",
      dateName: "overhead_press_tested_date",
    },
    {
      name: "power_clean_1rm",
      label: "Power Clean 1RM",
      dateName: "power_clean_tested_date",
    },
  ] as const;

  const baseline = useRef<TrainingStatsForm | undefined>(undefined);
  const busy = useRef(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);

  useEffect(() => {
    if (isMaxLiftLoading || busy.current || !userPreferences) return;
    const current = getValues();
    const previous = baseline.current;
    const next = { ...current };
    for (const { name, dateName } of liftInputs) {
      const row = exerciseMaxes[name];
      next[name] = !row ? null : userPreferences.unit_system === "us"
        ? String(Number(convertToUSWeight(row.one_rep_max).toPrecision(15))) : String(row.one_rep_max);
      next[dateName] = row?.tested_date ?? null;
    }
    baseline.current = next;
    reset(next);
    for (const key of Object.keys(next) as (keyof TrainingStatsForm)[]) {
      if (current[key] !== (previous?.[key] ?? null) && current[key] !== next[key]) {
        setValue(key, current[key], { shouldDirty: true });
      }
    }
  }, [isMaxLiftLoading, exerciseMaxes, userPreferences?.unit_system, saving]);

  const disabled = !isDirty || !userPreferences || isMaxLiftLoading || saving;
  const onSubmit = async () => {
    const previous = baseline.current;
    if (disabled || busy.current || !previous) return;
    const data = getValues();
    const values: Record<string, number | string> = {};
    const changes: Record<string, boolean> = {};
    for (const { name, dateName } of liftInputs) {
      const date = data[dateName];
      const weight = Number(data[name]);
      const changedWeight = weight !== Number(previous[name]);
      if (!changedWeight && date === previous[dateName] && (data[name] === previous[name] || weight > 0)) continue;
      if (!Number.isFinite(weight) || weight <= 0 || !validTestDate(date)) {
        setError("Enter a positive weight and a valid tested date for each changed exercise.");
        return;
      }
      values[name] = changedWeight ? convertToMetricWeight(weight) : exerciseMaxes[name].one_rep_max;
      values[dateName] = date;
      changes[name] = true;
    }
    if (!Object.keys(changes).length) return;
    busy.current = true;
    setSaving(true);
    setError("");
    try {
      const result = await insertMaxLifts(userPreferences.user_id, values, changes);
      if (!result.success) throw new Error();
      if (active.current) baseline.current = data;
    } catch {
      if (active.current) setError("Could not save training stats. Please try again.");
    } finally {
      busy.current = false;
      if (active.current) setSaving(false);
    }
  };

  return (
    <View
      style={[
        styles.container,
        {
          backgroundColor: theme.color.background,
          padding: theme.spacing.screenPadding,
        },
      ]}
    >
      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={{ gap: theme.spacing.xl, paddingBottom: 100 }}
      >
        {liftInputs.map((lift) => (
          <View
            key={lift.name}
            style={[
              styles.liftCard,
              {
                backgroundColor: theme.color.surface,
                borderColor: theme.color.border,
              },
            ]}
          >
            {/* 1RM input */}
            <View style={{ gap: theme.spacing.label }}>
              <Text
                style={[
                  styles.fieldLabel,
                  { color: theme.color.textSecondary },
                ]}
              >
                {lift.label.toUpperCase()}
              </Text>
              <Controller
                name={lift.name as keyof TrainingStatsForm}
                control={control}
                render={({ field: { onChange, onBlur, value } }) => (
                  <MetricInput unit="weight"
                    placeholder={`${lift.label} (${userPreferences?.unit_system === "us" ? "lbs" : "kg"})...`}
                    value={value ?? ""}
                    placeholderTextColor={theme.color.placeholderColor}
                    onChangeText={onChange}
                    onFocus={() => setFocusedField(lift.name)}
                    onBlur={() => {
                      setFocusedField(null);
                      onBlur();
                    }}
                    keyboardType="numeric"
                    style={[
                      styles.input,
                      {
                        backgroundColor: theme.color.input,
                        borderColor:
                          focusedField === lift.name
                            ? theme.color.accentActive
                            : theme.color.border,
                        color: theme.color.textPrimary,
                      },
                    ]}
                  />
                )}
              />
            </View>

            {/* Date input */}
            <View style={{ gap: theme.spacing.label }}>
              <Text
                style={[
                  styles.fieldLabel,
                  { color: theme.color.textSecondary },
                ]}
              >
                LAST TESTED
              </Text>
              <Controller
                name={lift.dateName as keyof TrainingStatsForm}
                control={control}
                render={({ field: { onChange, value } }) => (
                  <>
                    <Pressable
                      onPress={() => setShowDatePicker(lift.dateName)}
                      style={({ pressed }) => [
                        styles.input,
                        {
                          backgroundColor: theme.color.input,
                          borderColor:
                            showDatePicker === lift.dateName
                              ? theme.color.accentActive
                              : theme.color.border,
                          opacity: pressed ? 0.7 : 1,
                          justifyContent: "center",
                        },
                      ]}
                    >
                      <Text
                        style={{
                          color: value
                            ? theme.color.textPrimary
                            : theme.color.placeholderColor,
                        }}
                      >
                        {value || "YYYY-MM-DD"}
                      </Text>
                    </Pressable>
                    {showDatePicker === lift.dateName && (
                      <DateTimePicker
                        value={value ? new Date(value + 'T12:00:00') : new Date()}
                        mode="date"
                        display={Platform.OS === "ios" ? "spinner" : "default"}
                        onChange={(_, selectedDate) => {
                          setShowDatePicker(null);
                          if (selectedDate)
                            onChange(format(selectedDate, "yyyy-MM-dd"));
                        }}
                      />
                    )}
                  </>
                )}
              />
            </View>

            {/* Calculate button */}
            <Pressable
              style={({ pressed }) => [
                styles.calcButton,
                {
                  borderColor: theme.color.accent,
                  opacity: pressed ? 0.7 : 1,
                },
              ]}
              onPress={() => {
                setCalculateRepMax({
                  name: lift.name,
                  label: lift.label,
                } as Parameters<typeof setCalculateRepMax>[0]);
                setShowModal(true);
              }}
            >
              <Text
                style={[styles.calcButtonText, { color: theme.color.accent }]}
              >
                Calculate from Rep Max
              </Text>
            </Pressable>
          </View>
        ))}

        {!!error && <Text accessibilityRole="alert">{error}</Text>}
        <Pressable
          onPress={onSubmit}
          style={({ pressed }) => [
            styles.saveButton,
            {
              backgroundColor: disabled
                ? theme.color.surface
                : theme.color.accentStrong,
              borderColor: theme.color.border,
              opacity: pressed ? 0.8 : 1,
            },
          ]}
          disabled={disabled}
        >
          <Text
            style={[
              styles.saveButtonText,
              { color: !disabled ? "#fff" : theme.color.textSecondary },
            ]}
          >
            Save Training Stats
          </Text>
        </Pressable>
      </ScrollView>

      <RepMaxModal
        visible={showModal}
        onClose={() => {
          setShowModal(false);
          setReps(0);
          setWeight(0);
          setOneRepMax(null);
        }}
        title={calculateRepMax.label}
      >
        <View style={{ gap: theme.spacing.label }}>
          <Text
            style={[styles.fieldLabel, { color: theme.color.textSecondary }]}
          >
            REPS
          </Text>
          <MetricInput unit="reps"
            placeholder="Reps..."
            value={reps > 0 ? reps.toString() : ""}
            placeholderTextColor={theme.color.placeholderColor}
            onChangeText={(v) => setReps(v === "" ? 0 : Number(v))}
            onFocus={() => setFocusedField("reps")}
            onBlur={() => setFocusedField(null)}
            keyboardType="numeric"
            style={[
              styles.input,
              {
                backgroundColor: theme.color.input,
                borderColor:
                  focusedField === "reps"
                    ? theme.color.accentActive
                    : theme.color.border,
                color: theme.color.textPrimary,
              },
            ]}
          />
        </View>

        <View style={{ gap: theme.spacing.label }}>
          <Text
            style={[styles.fieldLabel, { color: theme.color.textSecondary }]}
          >
            WEIGHT
          </Text>
          <MetricInput unit="weight"
            placeholder="Weight..."
            value={weight.toString()}
            placeholderTextColor={theme.color.placeholderColor}
            onChangeText={(v) => setWeight(v === "" ? 0 : Number(v))}
            onFocus={() => setFocusedField("weight")}
            onBlur={() => setFocusedField(null)}
            keyboardType="numeric"
            style={[
              styles.input,
              {
                backgroundColor: theme.color.input,
                borderColor:
                  focusedField === "weight"
                    ? theme.color.accentActive
                    : theme.color.border,
                color: theme.color.textPrimary,
              },
            ]}
          />
        </View>

        {oneRepMax !== null && (
          <View
            style={[
              styles.resultCard,
              {
                backgroundColor: theme.color.surface2,
                borderColor: theme.color.border,
              },
            ]}
          >
            <Text
              style={[styles.fieldLabel, { color: theme.color.textSecondary }]}
            >
              ESTIMATED 1RM
            </Text>
            <Text
              style={[styles.resultValue, { color: theme.color.textPrimary }]}
            >
              {oneRepMax} {userPreferences?.unit_system === "us" ? "lbs" : "kg"}
            </Text>
          </View>
        )}

        <Pressable
          onPress={() => {
            if (userPreferences?.rm_formula !== undefined) {
              setOneRepMax(
                parseFloat(
                  calculate1RM(
                    weight,
                    reps,
                    userPreferences.rm_formula,
                  ).toFixed(2),
                ),
              );
            }
          }}
          style={({ pressed }) => [
            styles.saveButton,
            {
              backgroundColor:
                oneRepMax === null
                  ? theme.color.accentStrong
                  : theme.color.surface,
              borderColor: theme.color.border,
              opacity: pressed ? 0.8 : 1,
            },
          ]}
          disabled={oneRepMax !== null}
        >
          <Text
            style={{
              color: oneRepMax === null ? "#fff" : theme.color.textSecondary,
              fontSize: 15,
              fontWeight: "600",
            }}
          >
            Calculate 1RM
          </Text>
        </Pressable>

        {oneRepMax !== null && (
          <View style={{ flexDirection: "row", gap: 12 }}>
            <Pressable
              onPress={() => {
                if (calculateRepMax.name)
                  setValue(calculateRepMax.name, oneRepMax.toFixed(2), {
                    shouldDirty: true,
                    shouldValidate: true,
                    shouldTouch: true,
                  });
                setShowModal(false);
                setReps(0);
                setWeight(0);
                setOneRepMax(null);
              }}
              style={({ pressed }) => [
                styles.saveButton,
                {
                  flex: 1,
                  backgroundColor: theme.color.accentStrong,
                  borderColor: theme.color.border,
                  opacity: pressed ? 0.8 : 1,
                },
              ]}
            >
              <Text style={{ color: "#fff", fontSize: 15, fontWeight: "600" }}>
                Use This Value
              </Text>
            </Pressable>
            <Pressable
              onPress={() => {
                setReps(0);
                setWeight(0);
                setOneRepMax(null);
              }}
              style={({ pressed }) => [
                styles.saveButton,
                {
                  flex: 1,
                  backgroundColor: theme.color.surface,
                  borderColor: theme.color.border,
                  opacity: pressed ? 0.8 : 1,
                },
              ]}
            >
              <Text
                style={{
                  color: theme.color.textPrimary,
                  fontSize: 15,
                  fontWeight: "600",
                }}
              >
                Reset
              </Text>
            </Pressable>
          </View>
        )}
      </RepMaxModal>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  fieldLabel: { fontSize: 11, fontWeight: "700", letterSpacing: 0.8 },
  input: { borderWidth: 1, padding: 10, borderRadius: 8, fontSize: 15 },
  liftCard: {
    borderWidth: 1,
    borderRadius: 10,
    padding: 14,
    gap: 12,
  },
  calcButton: {
    padding: 11,
    borderRadius: 8,
    borderWidth: 1,
    alignItems: "center",
  },
  calcButtonText: { fontWeight: "600", fontSize: 14 },
  saveButton: {
    borderWidth: 1,
    padding: 14,
    borderRadius: 8,
    alignItems: "center",
  },
  saveButtonText: { fontSize: 15, fontWeight: "600" },
  resultCard: {
    padding: 14,
    borderRadius: 8,
    borderWidth: 1,
    gap: 4,
  },
  resultValue: { fontSize: 24, fontWeight: "700" },
});
