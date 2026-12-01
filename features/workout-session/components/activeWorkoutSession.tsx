import {
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { FormProvider, useForm, useFormContext, useWatch } from "react-hook-form";
import { useExerciseReorderScroll } from "@/hooks/useExerciseReorderScroll";
import { useWorkoutLeaveGuard } from "@/hooks/useWorkoutLeaveGuard";

import { Workout } from "@/types/interfaces/types";
import { emptyCircuitMessages } from "@/utils/circuitValidation";
import { useColorTheme } from "@/context/colorThemeContext";
import {
  useWorkoutSession,
  WorkoutSessionProvider,
} from "@/context/WorkoutSessionContext";

import { NameInput } from "@/features/create-workout/components/nameInput";
import { DateTimePickerInput } from "@/features/create-workout/components/dateTimePicker";
import { DescriptionInput } from "@/features/create-workout/components/descriptionInput";
import DurationWheelPicker from "@/features/create-workout/components/durationWheelPicker";
import { PerceivedEffortInput } from "@/features/create-workout/components/perceivedEffort";
import { CompleteWorkoutButton } from "@/features/create-workout/components/complete";
import { StrengthBuilder } from "@/features/create-workout/components/strengthBuilder";
import { CardioBuilder } from "@/features/create-workout/components/cardioBuilder";
import { CircuitBuilder } from "@/features/create-workout/components/circuitBuilder";
import { SaveAsTemplate } from "./SaveAsTemplate";
import { UnsavedChangesModal } from "./UnsavedChangesModal";
import UpdateManagerFabButton from "./updateManagerFabButton";

interface ActiveWorkoutSessionProps {
  workout: Workout;
}

function ActiveWorkoutSessionContent({ workout }: ActiveWorkoutSessionProps) {
  const { theme } = useColorTheme();
  const session = useWorkoutSession();
  const { isUpdateNeeded, saveError } = session;
  const { leaveError, modalProps } = useWorkoutLeaveGuard(workout.id, workout.user_id, session);
  const exercises = useWatch<Workout, "exercises">({ name: "exercises" });
  const { getValues } = useFormContext<Workout>();
  const reorderScroll = useExerciseReorderScroll((exercises ?? []).map(exercise => exercise.id));
  const followMovedExercise = (id: string) => reorderScroll.followExercise(id,
    (getValues("exercises") ?? []).map(exercise => exercise.id));
  const circuits = useWatch<Workout, "circuit_rounds">({ name: "circuit_rounds" });
  const hasEmptyCircuits = emptyCircuitMessages(exercises, circuits).length > 0;
  const workoutType = useWatch<Workout>({
    name: "workoutType",
  });

  return (
    <SafeAreaView
      style={{
        flex: 1,
        backgroundColor: theme.color.background,
      }}
      edges={["top", "bottom"]}
    >
      <KeyboardAvoidingView
        style={{ flex: 1 }}
        behavior={Platform.OS === "ios" ? "padding" : "height"}
      >
        {leaveError && <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={{ color: theme.color.textPrimary }}>{saveError?.message ?? leaveError}</Text>}
        <ScrollView
          ref={reorderScroll.scrollRef}
          innerViewRef={reorderScroll.contentRef}
          onLayout={reorderScroll.onViewportLayout}
          onScroll={reorderScroll.onScroll}
          onTouchStart={reorderScroll.cancelFollow}
          onScrollBeginDrag={reorderScroll.cancelFollow}
          scrollEventThrottle={16}
          style={{ flex: 1 }}
          contentContainerStyle={{
            gap: theme.spacing.lg,
            paddingVertical: theme.spacing.screenPadding,
          }}
          keyboardShouldPersistTaps="handled"
        >
          <View
            style={[
              styles.typeWrapper,
              {
                gap: theme.spacing.label,
                backgroundColor: theme.color.input,
                borderColor: theme.color.border,
              },
            ]}
          >
            <Text
              style={[
                styles.fieldLabel,
                {
                  color: theme.color.textSecondary,
                  paddingLeft: 8,
                },
              ]}
            >
              WORKOUT TYPE:
            </Text>

            <Text style={{ color: theme.color.textPrimary }}>
              {` ${workoutType}`}
            </Text>
          </View>

          <NameInput />

          <DateTimePickerInput />

          <DescriptionInput />

          {workoutType === "strength" && (
            <View style={{ gap: theme.spacing.lg }}>
              <StrengthBuilder onExerciseMoved={followMovedExercise} onExerciseLayout={reorderScroll.onExerciseLayout} />
              <CardioBuilder isFinisher savedDisplay />
            </View>
          )}

          {workoutType === "circuit" && <CircuitBuilder onExerciseMoved={followMovedExercise} onExerciseLayout={reorderScroll.onExerciseLayout} />}

          {workoutType === "cardio" && <CardioBuilder savedDisplay />}

          <DurationWheelPicker />

          <PerceivedEffortInput />

          <SaveAsTemplate workoutId={workout.id} ownerId={workout.user_id} />
          <CompleteWorkoutButton />
        </ScrollView>
        {(isUpdateNeeded || hasEmptyCircuits) && <UpdateManagerFabButton />}
      </KeyboardAvoidingView>
      <UnsavedChangesModal {...modalProps} />
    </SafeAreaView>
  );
}

export default function ActiveWorkoutSession({
  workout,
}: ActiveWorkoutSessionProps) {
  const { theme } = useColorTheme();
  const methods = useForm<Workout>({
    defaultValues: {
      id: workout.id,
      user_id: workout.user_id,
      name: workout.name,
      description: workout.description ?? "",
      workoutType: workout.workoutType,
      scheduled_datetime: workout.scheduled_datetime,
      duration: workout.duration,
      perceived_effort: workout.perceived_effort,
      is_completed: workout.is_completed,
      completed_at: workout.completed_at ?? null,
      exercises: workout.exercises ?? [],
      cardio_entries: workout.cardio_entries ?? [],
      circuit_rounds: workout.circuit_rounds ?? [],
    },
  });

  return (
    <FormProvider {...methods}>
      <WorkoutSessionProvider workout={workout} textColor={theme.color.textPrimary}>
        <ActiveWorkoutSessionContent workout={workout} />
      </WorkoutSessionProvider>
    </FormProvider>
  );
}

const styles = StyleSheet.create({
  fieldLabel: {
    fontSize: 11,
    fontWeight: "700",
    letterSpacing: 0.8,
  },

  typeWrapper: {
    flexDirection: "row",
    width: "100%",
    borderWidth: 1,
    borderRadius: 8,
    height: 40,
    alignItems: "center",
  },
});
