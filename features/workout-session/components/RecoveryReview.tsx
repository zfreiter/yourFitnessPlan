import { useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import type { Workout } from "@/types/interfaces/types";

/** Retained conflicts are inspectable without putting them into the live form. */
export function RecoveryReview({workout, color}: {workout: Workout; color?: string}) {
  const [open, setOpen] = useState(false);
  return <View>
    <Pressable accessibilityRole="button" accessibilityLabel="Review stored workout progress" onPress={() => setOpen(value => !value)} style={{minHeight: 44, padding: 12}}>
      <Text style={{color}}>{open ? "Hide stored progress" : "Review stored progress"}</Text>
    </Pressable>
    {open && <ScrollView style={{maxHeight: 240}} accessibilityLabel="Stored workout progress, read only">
      <Text style={{color}}>{workout.name} · {workout.workoutType}</Text>
      <Text style={{color}}>{workout.description}</Text>
      <Text style={{color}}>{workout.scheduled_datetime} · {workout.duration ?? 0} minutes · {workout.perceived_effort ?? ""}</Text>
      <Text style={{color}}>{workout.is_completed ? "Marked complete in stored progress" : "Unfinished workout"}</Text>
      {workout.exercises.map(exercise => <View key={exercise.id}>
        <Text style={{color}}>{exercise.exercise_order + 1}. {exercise.exercise_name} {exercise.group_type ?? ""} {exercise.round_number ? `(${exercise.round_number} rounds)` : ""}</Text>
        <Text style={{color}}>{exercise.description}</Text>
        {exercise.sets.map(set => <Text style={{color}} key={set.id}>{set.set_order}. {set.is_warmup ? "Warmup" : set.is_max ? "Max" : "Working"}: {set.reps ?? "—"} reps · {set.weight ?? "—"} weight · {set.time ?? "—"} time · {set.distance ?? "—"} distance</Text>)}
      </View>)}
      {workout.circuit_rounds.map(round => <Text style={{color}} key={round.id}>Circuit: {round.round_number} rounds · {round.rest_after_round} seconds rest · {round.notes}</Text>)}
      {workout.cardio_entries.map(entry => <View key={entry.id}>
        <Text style={{color}}>{entry.activity} · {entry.mode} {entry.is_finisher ? "· Finisher" : ""} · {entry.duration ?? "—"} duration · {entry.distance ?? "—"} distance · {entry.calories ?? "—"} calories · {entry.heart_rate_avg ?? "—"} heart rate · {entry.heart_rate_zone ?? ""}</Text>
        <Text style={{color}}>{entry.notes}</Text>
        {entry.intervals.map(interval => <Text style={{color}} key={interval.id}>{interval.interval_order}. Work {interval.work_duration ?? "—"} · rest {interval.rest_duration ?? "—"} · distance {interval.distance ?? "—"} · calories {interval.calories ?? "—"} · {interval.notes}</Text>)}
      </View>)}
    </ScrollView>}
  </View>;
}
