import { traceUi, runUiAction } from "@/utils/uiDiagnostics";
import { useWorkoutHeaderSave } from "@/hooks/useWorkoutHeaderSave";
import { Alert, Text } from "react-native";
import { useRef, useState } from "react";
import { useSessionLifetime } from "@/hooks/useSessionLifetime";
import { assertNoEmptyCircuits, emptyCircuitMessages } from "@/utils/circuitValidation";
import { useColorTheme } from "@/context/colorThemeContext";
import { useFormContext, useWatch } from "react-hook-form";
import {
  CreateWorkoutForm,
  Workout,
  WorkoutType,
} from "@/types/interfaces/types";
import { workoutService } from "@/services/workoutService";
import { useAuth } from "@/context/authContext";
import { useWorkout } from "@/context/workoutContext";
import { useRouter } from "expo-router";

const convertFormToWorkout = (
  form: CreateWorkoutForm,
  userId: string,
): Workout => {
  return {
    id: form.id,
    user_id: userId,
    name: form.name,
    workoutType: form.workoutType as WorkoutType, // cast away 'select' option
    scheduled_datetime: form.scheduled_datetime,
    description: form.description,
    duration: form.duration,
    perceived_effort: form.perceived_effort,
    is_completed: form.is_completed,
    completed_at: form.completed_at,
    exercises: form.exercises ?? [],
    cardio_entries: form.cardio_entries ?? [],
    circuit_rounds: form.circuit_rounds ?? [],
  };
};

function ValidationMessages({ messages }: { messages: string[] }) {
  const { theme } = useColorTheme();
  return <>{messages.map(message => <Text key={message} accessibilityRole="alert" accessibilityLiveRegion="polite" style={{ color: theme.color.danger }}>{message}</Text>)}</>;
}

// Screen-level messages scroll with the form.
export function CreateWorkoutValidationMessages() {
  const { control } = useFormContext<CreateWorkoutForm>();
  const [exercises, circuits] = useWatch({ control, name: ["exercises", "circuit_rounds"] });
  return <ValidationMessages messages={emptyCircuitMessages(exercises, circuits)} />;
}

type DraftRecovery = {
  busy: boolean;
  onSaveStart: () => void;
  onSaveEnd: () => void;
  onCommitted: () => Promise<void> | undefined;
};

export function CreateWorkoutButton({ showValidationMessages = true, draftRecovery }: {
  showValidationMessages?: boolean;
  draftRecovery?: DraftRecovery;
}) {
  const { user, sessionKey, isCurrentSession } = useAuth();
  const { insertWorkout, reportCommittedReloadFailure, pendingCommittedReloads, workouts } = useWorkout();
  const isMountedSession = useSessionLifetime();
  const isCurrent = () => isMountedSession() && (!isCurrentSession || (!!user?.id && isCurrentSession(user.id, sessionKey)));
  const router = useRouter();

  const { control, getValues } = useFormContext<CreateWorkoutForm>();
  const [name, exercises, circuits] = useWatch({ control, name: ["name", "exercises", "circuit_rounds"] });
  const workoutId = useWatch({ control, name: "id" });
  const hasName = !!name?.trim();
  const messages = emptyCircuitMessages(exercises, circuits);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const submitting = useRef(false);
  const committed = useRef(false);
  const [isCommitted, setIsCommitted] = useState(false);
  const alreadyCommitted = isCommitted || pendingCommittedReloads?.includes(workoutId) || workouts?.some(workout => workout.id === workoutId);
  const disabled = !hasName || messages.length > 0 || isSubmitting || !!alreadyCommitted || !!draftRecovery?.busy;

  const submitWorkout = async () => {
    if (!isCurrent() || submitting.current || committed.current || alreadyCommitted || draftRecovery?.busy) return;
    if (!user?.id) { traceUi("create-workout", "guard", { reason: "no-user" }); return; }

    const workout = JSON.parse(JSON.stringify(convertFormToWorkout(getValues(), user.id))) as Workout;
    try {
      assertNoEmptyCircuits(workout.exercises, workout.circuit_rounds);
    } catch (error) {
      Alert.alert("Empty circuit", (error as Error).message);
      return;
    }
    // console.log("workout ", JSON.stringify(workout, null, 2));
    // console.log("========== VALIDATING WORKOUT ==========");

    // workout.exercises.forEach((exercise, exerciseIndex) => {
    //   console.log(
    //     `Exercise ${exerciseIndex}: ${exercise.exercise_name}`,
    //     "\n  Exercise ID:",
    //     exercise.id,
    //     "\n  Workout ID:",
    //     exercise.workout_id,
    //   );

    //   exercise.sets.forEach((set, setIndex) => {
    //     const valid = set.workout_exercise_id === exercise.id;

    //     console.log(
    //       `  Set ${setIndex}`,
    //       "\n    Set ID:",
    //       set.id,
    //       "\n    Parent ID:",
    //       set.workout_exercise_id,
    //       "\n    Expected :",
    //       exercise.id,
    //       "\n    Match    :",
    //       valid ? "✅" : "❌",
    //     );

    //     if (!valid) {
    //       console.error("❌ INVALID SET FOUND");
    //       console.log({
    //         exercise,
    //         set,
    //       });
    //     }
    //   });
    // });

    // console.log("========== VALIDATION COMPLETE ==========");

    submitting.current = true;
    setIsSubmitting(true);
    try {
      draftRecovery?.onSaveStart();
      const result = await runUiAction("create-workout.sqlite", () => workoutService.insertWorkout(workout, user.id));

      if (!isCurrent()) return;
      if (result.success) committed.current = true;

      if (!result.success) {
        traceUi("create-workout", "failed");
        console.error("Error inserting workout: ", result.error);
        return;
      }

      // update context
      setIsCommitted(true);
      await draftRecovery?.onCommitted();
      if (!isCurrent()) return;
      if (result.data) insertWorkout(result.data);
      else reportCommittedReloadFailure?.(workout);
      // navigate to home
      runUiAction("create-workout.navigation", () => router.push("/(app)/main/home"), { destination: "/(app)/main/home" });
    } finally {
      submitting.current = false;
      if (isCurrent()) {
        draftRecovery?.onSaveEnd();
        setIsSubmitting(false);
      }
    }
  };

  useWorkoutHeaderSave(
    () => runUiAction("create-workout", submitWorkout),
    disabled, isSubmitting, true,
  );
  return showValidationMessages ? <ValidationMessages messages={messages} /> : null;
}
