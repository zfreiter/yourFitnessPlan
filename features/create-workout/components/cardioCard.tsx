import { Pressable, StyleSheet, Switch, Text, TextInput, View } from "react-native";
import { Picker } from "@react-native-picker/picker";
import { randomUUID } from "expo-crypto";
import { AppButton } from "@/components/button";
import { useColorTheme } from "@/context/colorThemeContext";
import { CardioEntry, CreateWorkoutForm } from "@/types/interfaces/types";
import React from "react";
import Ionicons from "@expo/vector-icons/Ionicons";
import { Controller, useFormContext } from "react-hook-form";
import { ACTIVITIES, HEART_RATE_ZONES } from "./addCardioModal/cardioLibrary";

interface CardioCardProps {
  entry: CardioEntry;
  entryOrder: number;
  onRemove?: () => void;
  templateEditing?: boolean;
}

export function CardioCard({ entry, entryOrder, onRemove, templateEditing }: CardioCardProps) {
  const { theme } = useColorTheme();

  // Keep registered values when cards unmount or field-array indices change.
  const { control, getValues, setValue } = useFormContext<CreateWorkoutForm>();
  const path = `cardio_entries.${entryOrder}` as const;
  const addInterval = () => {
    const intervals = getValues(`${path}.intervals`) ?? [];
    return [...intervals, {id: randomUUID(), cardio_entry_id: entry.id, interval_order: intervals.length + 1}];
  };
  const setMode = (mode: CardioEntry["mode"]) => {
    if (mode === getValues(`${path}.mode`)) return;
    setValue(`${path}.mode`, mode, {shouldDirty: true});
    setValue(`${path}.intervals`, mode === "intervals" ? addInterval() : [], {shouldDirty: true});
  };
  const notes = (label: string, name: `${typeof path}.notes` | `${typeof path}.intervals.${number}.notes`) =>
    <Controller control={control} name={name} render={({field}) => <View style={{gap: 4, width: "100%"}}>
      <Text style={{color: theme.color.textSecondary}}>{label}</Text>
      <TextInput accessibilityLabel={label} value={field.value ?? ""} onChangeText={field.onChange} onBlur={field.onBlur}
        style={[styles.input, {color: theme.color.textPrimary, backgroundColor: theme.color.input, borderColor: theme.color.border}]} />
    </View>} />;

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
      {/* Header */}
      <View style={styles.header}>
        <View style={styles.headerLeft}>
          <Text
            style={[
              styles.name,
              {
                color: theme.color.textPrimary,
              },
            ]}
          >
            {entry.activity}
          </Text>

          <Text
            style={[
              styles.mode,
              {
                color: theme.color.textSecondary,
              },
            ]}
          >
            {entry.mode}
            {entry.is_finisher ? " • Finisher" : ""}
          </Text>
        </View>

        {onRemove && (
          <Pressable
            onPress={onRemove}
            accessibilityLabel={templateEditing ? `Remove cardio entry ${entryOrder + 1}` : undefined}
            hitSlop={8}
            style={({ pressed }) => ({
              opacity: pressed ? 0.6 : 1,
              padding: 4,
            })}
          >
            <Ionicons
              name="trash-outline"
              size={18}
              color={theme.color.danger}
            />
          </Pressable>
        )}
      </View>

      {templateEditing && <View style={{gap: 6}}>
        <Text style={{color: theme.color.textSecondary}}>Activity</Text>
        <Picker accessibilityLabel="Cardio activity" selectedValue={entry.activity} style={{color: theme.color.textPrimary}}
          onValueChange={(activity: CardioEntry["activity"]) => {
            setValue(`${path}.activity`, activity, {shouldDirty: true});
            if (ACTIVITIES.some(item => item.value === activity && item.intervalOnly)) setMode("intervals");
          }}>
          {ACTIVITIES.map(activity => <Picker.Item key={activity.value} label={activity.label} value={activity.value} />)}
        </Picker>
        <Text style={{color: theme.color.textSecondary}}>Mode</Text>
        <Picker accessibilityLabel="Cardio mode" selectedValue={entry.mode} style={{color: theme.color.textPrimary}}
          onValueChange={setMode}>
          <Picker.Item label="Simple" value="simple" enabled={!ACTIVITIES.some(activity => activity.value === entry.activity && activity.intervalOnly)} />
          <Picker.Item label="Intervals" value="intervals" />
        </Picker>
        <Text style={{color: theme.color.textSecondary}}>Heart rate zone</Text>
        <Picker accessibilityLabel="Heart rate zone" selectedValue={entry.heart_rate_zone ?? ""} style={{color: theme.color.textPrimary}}
          onValueChange={(zone: NonNullable<CardioEntry["heart_rate_zone"]> | "") => setValue(`${path}.heart_rate_zone`, zone || null, {shouldDirty: true})}>
          <Picker.Item label="None" value="" />
          {HEART_RATE_ZONES.map(zone => <Picker.Item key={zone.value} label={zone.label} value={zone.value} />)}
        </Picker>
        <View style={{flexDirection: "row", alignItems: "center", justifyContent: "space-between"}}>
          <Text style={{color: theme.color.textPrimary}}>Finisher</Text>
          <Switch accessibilityLabel="Cardio finisher" value={!!entry.is_finisher}
            onValueChange={value => setValue(`${path}.is_finisher`, value ? 1 : 0, {shouldDirty: true})} />
        </View>
        {notes("Cardio notes", `${path}.notes`)}
      </View>}

      {/* Inputs */}
      <View style={styles.inputs}>
        <Controller
          control={control}
          name={`cardio_entries.${entryOrder}.duration`}
          render={({ field: { value, onChange, onBlur } }) => {
            return (
              <CardioInput
                label="Duration"
                accessibilityLabel={templateEditing ? "Cardio duration" : undefined}
                value={value}
                onChange={onChange}
                onBlur={onBlur}
                keyboardType="numeric"
              />
            );
          }}
        />

        <Controller
          control={control}
          name={`cardio_entries.${entryOrder}.distance`}
          render={({ field: { value, onChange, onBlur } }) => (
            <CardioInput
              label="Distance"
              accessibilityLabel={templateEditing ? "Cardio distance" : undefined}
              value={value}
              onChange={onChange}
              onBlur={onBlur}
              keyboardType="decimal-pad"
            />
          )}
        />

        <Controller
          control={control}
          name={`cardio_entries.${entryOrder}.calories`}
          render={({ field: { value, onChange, onBlur } }) => (
            <CardioInput
              label="Calories"
              value={value}
              onChange={onChange}
              onBlur={onBlur}
              keyboardType="numeric"
            />
          )}
        />

        {!templateEditing && <Controller
          control={control}
          name={`cardio_entries.${entryOrder}.heart_rate_avg`}
          render={({ field: { value, onChange, onBlur } }) => (
            <CardioInput
              label="AVG HR (BPM)"
              suffix="bpm"
              value={value}
              onChange={onChange}
              onBlur={onBlur}
              keyboardType="numeric"
            />
          )}
        />}
      </View>

      {entry.mode === "intervals" && entry.intervals.map((interval, index) => (
        <View key={interval.id} style={styles.inputs}>
          <Text style={{ color: theme.color.textSecondary, width: templateEditing ? "100%" : undefined }}>
            Interval {templateEditing ? index + 1 : interval.interval_order}
          </Text>
          {(["work_duration", "rest_duration", "distance", "calories"] as const).map((metric) => (
            <Controller
              key={metric}
              control={control}
              name={`cardio_entries.${entryOrder}.intervals.${index}.${metric}`}
              render={({ field: { value, onChange, onBlur } }) => (
                <CardioInput
                  label={{ work_duration: "Work (sec)", rest_duration: "Rest (sec)", distance: "Distance (km)", calories: "Calories" }[metric]}
                  accessibilityLabel={templateEditing ? `Interval ${index + 1} ${metric.replace("_", " ")}` : undefined}
                  value={value}
                  onChange={(value) => onChange(value ?? undefined)}
                  onBlur={onBlur}
                  keyboardType={metric === "distance" ? "decimal-pad" : "numeric"}
                />
              )}
            />
          ))}
          {templateEditing && <>
            {notes(`Interval ${index + 1} notes`, `${path}.intervals.${index}.notes`)}
            {entry.intervals.length > 1 && <AppButton title={`Remove interval ${index + 1}`} onPress={() => {
              const intervals = (getValues(`${path}.intervals`) ?? []).filter(item => item.id !== interval.id);
              setValue(`${path}.intervals`, intervals, {shouldDirty: true});
            }} />}
          </>}
        </View>
      ))}
      {templateEditing && entry.mode === "intervals" && <AppButton title="Add interval"
        onPress={() => setValue(`${path}.intervals`, addInterval(), {shouldDirty: true})} />}

      {/* Extra info */}
      {!templateEditing && entry.heart_rate_zone && (
        <Text
          style={[
            styles.zone,
            {
              color: theme.color.textSecondary,
            },
          ]}
        >
          Heart Rate Zone: {entry.heart_rate_zone.toUpperCase()}
        </Text>
      )}

      {entry.mode === "intervals" && (
        <Text
          style={[
            styles.zone,
            {
              color: theme.color.textSecondary,
            },
          ]}
        >
          {entry.intervals.length}{" "}
          {entry.intervals.length === 1 ? "interval" : "intervals"}
        </Text>
      )}
    </View>
  );
}

interface CardioInputProps {
  label: string;
  accessibilityLabel?: string;
  value?: number | null;
  suffix?: string;
  keyboardType: "numeric" | "decimal-pad";
  onChange: (value: number | null) => void;
  onBlur: () => void;
}

function CardioInput({
  label,
  accessibilityLabel,
  value,
  suffix,
  keyboardType,
  onChange,
  onBlur,
}: CardioInputProps) {
  const { theme } = useColorTheme();

  return (
    <View style={styles.inputGroup}>
      <Text
        style={[
          styles.inputLabel,
          {
            color: theme.color.textSecondary,
          },
        ]}
      >
        {label}
      </Text>

      <View style={styles.inputWrapper}>
        <TextInput
          accessibilityLabel={accessibilityLabel}
          style={[
            styles.input,
            {
              color: theme.color.textPrimary,
              backgroundColor: theme.color.input,
              borderColor: theme.color.border,
            },
          ]}
          value={value?.toString() ?? ""}
          keyboardType={keyboardType}
          onBlur={onBlur}
          onChangeText={(text) => {
            if (text === "") {
              onChange(null);
              return;
            }

            const number = Number(text);

            if (!Number.isNaN(number)) {
              onChange(number);
            }
          }}
        />

        {suffix && (
          <Text
            style={[
              styles.suffix,
              {
                color: theme.color.textSecondary,
              },
            ]}
          >
            {suffix}
          </Text>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    borderWidth: 1,
    borderRadius: 10,
    padding: 12,
    gap: 12,
  },

  header: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "flex-start",
  },

  headerLeft: {
    gap: 2,
  },

  name: {
    fontSize: 15,
    fontWeight: "700",
    textTransform: "capitalize",
  },

  mode: {
    fontSize: 11,
    textTransform: "capitalize",
  },

  inputs: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 10,
  },

  inputGroup: {
    width: "47%",
    gap: 4,
  },

  inputLabel: {
    fontSize: 11,
    fontWeight: "600",
  },

  inputWrapper: {
    position: "relative",
    justifyContent: "center",
  },

  input: {
    height: 40,
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingRight: 38,
    fontSize: 14,
  },

  suffix: {
    position: "absolute",
    right: 8,
    fontSize: 10,
  },

  zone: {
    fontSize: 11,
  },
});
