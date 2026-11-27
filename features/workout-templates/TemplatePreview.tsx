import {Text, View} from "react-native";
import {useColorTheme} from "@/context/colorThemeContext";
import type {WorkoutTemplate} from "@/types/interfaces/workoutTemplatePersistence";

export function templateSummary(template: WorkoutTemplate) {
  const content = template.content;
  return `${content.exercises.length} exercises · ${content.exercises.reduce((sum, exercise) => sum + exercise.sets.length, 0)} sets · ${content.cardio_entries.length} cardio entries${content.circuit_rounds.length ? ` · ${content.circuit_rounds.length} circuits` : ""}`;
}

/** Read raw starting values; set weight/time/distance have no persisted unit tag. */
export function TemplatePreview({template}: {template: WorkoutTemplate}) {
  const {theme} = useColorTheme();
  const content = template.content;
  const text = {color: theme.color.textPrimary, fontFamily: theme.fonts.body, fontSize: 16, lineHeight: 24};
  const heading = {...text, fontFamily: theme.fonts.heading, fontSize: 18};
  const line = (label: string, value: unknown, suffix = "") => value == null ? null : `${label}: ${value}${suffix}`;
  return <View style={{gap: theme.spacing.md}}>
    <Text style={text}>{template.workoutType.charAt(0).toUpperCase() + template.workoutType.slice(1)} · {templateSummary(template)}</Text>
    {!!template.description && <Text style={text}>{template.description}</Text>}
    <Text style={text}>Starting workout name: {content.name}</Text>
    {!!content.description && <Text style={text}>{content.description}</Text>}
    {content.duration != null && <Text style={text}>Duration: {content.duration} min</Text>}
    {content.exercises.length > 0 && <Text style={text}>Set values are shown as stored; weight, time and distance units are not recorded in templates.</Text>}
    {content.exercises.map((exercise, index) => <View key={exercise.key} style={{gap: theme.spacing.sm}}>
      <Text accessibilityRole="header" style={heading}>{index + 1}. {exercise.exercise_name}</Text>
      {exercise.group_type && <Text style={text}>{exercise.group_type === "circuit"
        ? `Circuit ${content.circuit_rounds.findIndex(round => round.key === exercise.circuit_key) + 1} · ${exercise.round_number} rounds`
        : `${exercise.group_type === "superset" ? "Superset" : "Compound set"} ${content.exercises.filter((item, i, all) => item.group_type === exercise.group_type && all.findIndex(other => other.group_key === item.group_key) === i).findIndex(item => item.group_key === exercise.group_key) + 1}`}</Text>}
      {exercise.exercise_id === null && <Text style={text}>Exercise catalog reference unavailable; saved exercise details are shown.</Text>}
      {!!exercise.description && <Text style={text}>{exercise.description}</Text>}
      {exercise.sets.length === 0 && <Text style={text}>No starting sets</Text>}
      {exercise.sets.map((set, setIndex) => <Text key={set.key} style={text}>
        {`Set ${setIndex + 1} · ${(["reps", "weight", "time", "distance"] as const).map(unit => line(unit.charAt(0).toUpperCase() + unit.slice(1), set[unit])).filter(Boolean).join(" · ") || "No starting values"}${set.is_warmup ? " · Warm-up" : ""}${set.is_max ? " · Max" : ""}`}
      </Text>)}
    </View>)}
    {content.circuit_rounds.map((round, index) => <View key={round.key}>
      <Text accessibilityRole="header" style={heading}>Circuit {index + 1}</Text>
      <Text style={text}>{round.round_number} rounds · Rest after round: {round.rest_after_round}</Text>
      {!!round.notes && <Text style={text}>{round.notes}</Text>}
    </View>)}
    {content.cardio_entries.map((entry, index) => <View key={entry.key} style={{gap: theme.spacing.sm}}>
      <Text accessibilityRole="header" style={heading}>Cardio {index + 1}: {entry.activity} · {entry.mode}</Text>
      <Text style={text}>{[line("Duration", entry.duration, " min"), line("Distance", entry.distance, " km"), line("Calories", entry.calories), line("Heart rate zone", entry.heart_rate_zone), entry.is_finisher ? "Finisher" : null].filter(Boolean).join(" · ") || "No starting values"}</Text>
      {!!entry.notes && <Text style={text}>{entry.notes}</Text>}
      {entry.intervals.map((interval, intervalIndex) => <View key={interval.key}>
        <Text style={text}>{`Interval ${intervalIndex + 1} · ${[line("Work", interval.work_duration, " s"), line("Rest", interval.rest_duration, " s"), line("Distance", interval.distance, " km"), line("Calories", interval.calories)].filter(Boolean).join(" · ") || "No starting values"}`}</Text>
        {!!interval.notes && <Text style={text}>{interval.notes}</Text>}
      </View>)}
    </View>)}
  </View>;
}
