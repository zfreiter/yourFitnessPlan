import { useLocalSearchParams } from "expo-router";
import { initialScheduledDate } from "@/utils/scheduledDate";
import { useColorTheme } from "@/context/colorThemeContext";
import React, { useEffect, useRef, useState } from "react";
import {
  Alert,
  Keyboard,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  View,
  Text,
} from "react-native";
import * as Crypto from "expo-crypto";
import { FormProvider, useForm, useWatch } from "react-hook-form";
import type { CreateWorkoutForm } from "@/types/interfaces/types";
import { WorkoutTypePicker } from "@/features/create-workout/components/workoutTypePicker";
import { NameInput } from "@/features/create-workout/components/nameInput";
import { DescriptionInput } from "@/features/create-workout/components/descriptionInput";
import { DateTimePickerInput } from "@/features/create-workout/components/dateTimePicker";
import { StrengthBuilder } from "@/features/create-workout/components/strengthBuilder";
import { AddExerciseModal } from "@/features/create-workout/components/addExerciseModal";
import { OpenBuilder } from "@/features/create-workout/components/openBuilder";
import { CardioBuilder } from "@/features/create-workout/components/cardioBuilder";
import { CircuitBuilder } from "@/features/create-workout/components/circuitBuilder";
import { CreateWorkoutButton, CreateWorkoutValidationMessages } from "@/features/create-workout/components/createWorkoutButton";
import { PerceivedEffortInput } from "@/features/create-workout/components/perceivedEffort";
import { CompleteWorkoutButton } from "@/features/create-workout/components/complete";
import DurationWheelPicker from "@/features/create-workout/components/durationWheelPicker";
import { SafeAreaView } from "react-native-safe-area-context";
import { useHeaderHeight } from "@react-navigation/elements";
import { useNavigation, usePreventRemove, type NavigationAction } from "@react-navigation/native";
import { useExerciseReorderScroll } from "@/hooks/useExerciseReorderScroll";
import { useAuth } from "@/context/authContext";
import { CreateWorkoutTemplatePicker } from "@/features/create-workout/components/createWorkoutTemplatePicker";
import { useCreateWorkoutDraft } from "@/hooks/useCreateWorkoutDraft";
import { AppButton } from "@/components/button";

export default function CreateWorkout() {
  const { user, sessionKey } = useAuth();
  return <CreateWorkoutEditor key={JSON.stringify([user?.id, sessionKey])} ownerId={user?.id} />;
}

function CreateWorkoutEditor({ ownerId }: { ownerId?: string }) {
  const { date } = useLocalSearchParams<{ date?: string }>();

  const { theme } = useColorTheme();
  const headerHeight = useHeaderHeight();

  const [defaultValues] = useState<CreateWorkoutForm>(() => ({
    id: Crypto.randomUUID(),
    name: "",
    workoutType: "Select workout",
    duration: 0,
    scheduled_datetime: initialScheduledDate(date),
    perceived_effort: "easy",
    is_completed: 0,
    exercises: [],
    cardio_entries: [],
    circuit_rounds: [],
  }));

  const methods = useForm<CreateWorkoutForm>({
    defaultValues,
  });
  const draft = useCreateWorkoutDraft(ownerId, defaultValues, methods);
  const navigation = useNavigation();
  const blockedAction = useRef<NavigationAction | null>(null);
  const [leaveAction, setLeaveAction] = useState<NavigationAction | null>(null);
  usePreventRemove(draft.dirty || draft.saving, ({data}) => {
    if (Platform.OS === "android" && Keyboard.isVisible()) {
      Keyboard.dismiss();
      return;
    }
    if (blockedAction.current || draft.saving || draft.busy) return;
    const action = data.action;
    blockedAction.current = action;
    Alert.alert("Unsaved Changes", "Discard this workout draft before leaving?", [
      {text: "Continue Editing", style: "cancel", onPress: () => { blockedAction.current = null; }},
      {text: "Discard Changes", style: "destructive", onPress: () => {
        if (blockedAction.current !== action) return;
        void draft.discard().then(discarded => {
          if (discarded) setLeaveAction(action);
          else blockedAction.current = null;
        });
      }},
    ], {cancelable: false});
  });
  useEffect(() => {
    if (!leaveAction || draft.dirty || draft.saving) return;
    blockedAction.current = null;
    setLeaveAction(null);
    navigation.dispatch(leaveAction);
  }, [leaveAction, draft.dirty, draft.saving, navigation]);

  const {
    control,
    formState: { errors },
  } = methods;

  const workoutType = useWatch({ control, name: "workoutType" });
  const exercises = useWatch({ control, name: "exercises" }) ?? [];
  const cardioEntries = useWatch({ control, name: "cardio_entries" }) ?? [];
  const circuitRounds = useWatch({ control, name: "circuit_rounds" }) ?? [];
  const showCircuits = workoutType === "circuit" || circuitRounds.length > 0;
  const showStrength = workoutType === "strength" || exercises.some(exercise => exercise.group_type !== "circuit");
  const reorderScroll = useExerciseReorderScroll(exercises.map(exercise => exercise.id));
  const followMovedExercise = (id: string) => reorderScroll.followExercise(id,
    (methods.getValues("exercises") ?? []).map(exercise => exercise.id));

  if (draft.status.kind !== "ready") {
    const kind = draft.status.kind;
    return <SafeAreaView style={{flex: 1, padding: theme.spacing.screenPadding, gap: theme.spacing.lg, backgroundColor: theme.color.background}}>
      <Text accessibilityRole="header" accessibilityLiveRegion="polite" style={{color: theme.color.textPrimary}}>
        {!ownerId ? "Sign in to create a workout." : kind === "offer" ? "Recover unfinished workout?"
          : kind === "invalid" ? "This draft is invalid or uses an unsupported version."
          : kind === "unavailable" ? "Could not check for a saved workout draft." : "Checking for an unfinished workout…"}
      </Text>
      {draft.status.kind === "offer" && !!draft.status.values.name.trim() &&
        <Text style={{color: theme.color.textPrimary}}>{draft.status.values.name}</Text>}
      {kind === "offer" && <AppButton title="Restore Draft" disabled={draft.busy} onPress={draft.restore} />}
      {(kind === "offer" || kind === "invalid") && <AppButton title="Discard Draft" disabled={draft.busy} onPress={() => { void draft.discard(); }} />}
      {kind === "unavailable" && <>
        <AppButton title="Retry" onPress={draft.retry} />
        <AppButton title="Continue Without Recovery" onPress={draft.continueWithoutRecovery} />
      </>}
      {!!draft.warning && <Text accessibilityRole="alert" style={{color: theme.color.textDanger}}>{draft.warning}</Text>}
    </SafeAreaView>;
  }

  return (
    <FormProvider {...methods}>
      <SafeAreaView
        style={{
          flex: 1,
          backgroundColor: theme.color.background,
        }}
        edges={["bottom"]}
      >
        <KeyboardAvoidingView
          style={{ flex: 1 }}
          behavior={Platform.OS === "ios" ? "padding" : "height"}
          keyboardVerticalOffset={headerHeight}
        >
          <View
            style={{
              flex: 1,
              minHeight: 0,
              backgroundColor: theme.color.background,
              paddingHorizontal: theme.spacing.screenPadding,
            }}
          >
            <ScrollView
              pointerEvents={draft.busy || draft.saving ? "none" : "auto"}
              testID="create-workout-scroll"
              ref={reorderScroll.scrollRef}
              innerViewRef={reorderScroll.contentRef}
              onLayout={reorderScroll.onViewportLayout}
              onScroll={reorderScroll.onScroll}
              onTouchStart={reorderScroll.cancelFollow}
              onScrollBeginDrag={reorderScroll.cancelFollow}
              style={{ flexGrow: 1, flexShrink: 1, flexBasis: 0, minHeight: 0 }}
              contentContainerStyle={{
                gap: theme.spacing.lg,
                paddingVertical: theme.spacing.screenPadding,
              }}
              nestedScrollEnabled
              scrollEventThrottle={16}
              keyboardShouldPersistTaps="handled"
              keyboardDismissMode={Platform.OS === "ios" ? "interactive" : "on-drag"}
            >
              {ownerId && <CreateWorkoutTemplatePicker ownerId={ownerId} onApply={(form) => {
                reorderScroll.cancelFollow();
                methods.reset(form);
              }} />}
              {workoutType === "Select workout" && ownerId && (
                <Text accessibilityRole="header" style={{ color: theme.color.textPrimary }}>
                  Start from scratch
                </Text>
              )}

              <WorkoutTypePicker errors={errors} />
              {workoutType !== "Select workout" && (
                <View style={{ gap: theme.spacing.lg }}>
                  {/* Name */}

                  <NameInput />

                  {/* Date & Time */}
                  <DateTimePickerInput />
                </View>
              )}

              <View style={{ gap: theme.spacing.lg }}>
                {showCircuits
                  ? <CircuitBuilder
                    groupedPresentation
                    renderAddExercise={showStrength ? append => <AddExerciseModal WorkoutControl={control} appendExercise={append} /> : undefined}
                    onExerciseMoved={followMovedExercise}
                    onExerciseLayout={reorderScroll.onExerciseLayout}
                  />
                  : showStrength && <StrengthBuilder onExerciseMoved={followMovedExercise} onExerciseLayout={reorderScroll.onExerciseLayout} />}
                {(workoutType === "strength" || workoutType === "cardio" || cardioEntries.length > 0) &&
                  <CardioBuilder isFinisher={workoutType !== "cardio"} />}
                {workoutType === "open" && <OpenBuilder />}
              </View>

              {workoutType !== "Select workout" && (
                <View style={{ gap: theme.spacing.lg }}>
                  <DescriptionInput />

                  <DurationWheelPicker />

                  <PerceivedEffortInput />

                  <CompleteWorkoutButton />
                </View>
              )}
              <CreateWorkoutValidationMessages />

            </ScrollView>

            {!!draft.warning && <Text accessibilityRole="alert" style={{color: theme.color.textDanger}}>{draft.warning}</Text>}
            <CreateWorkoutButton showValidationMessages={false} draftRecovery={draft} />
          </View>
        </KeyboardAvoidingView>
      </SafeAreaView>
    </FormProvider>
  );
}

const styles = StyleSheet.create({
  fieldLabel: {
    fontSize: 11,
    fontWeight: "700",
    letterSpacing: 0.8,
  },
  errorText: {
    fontSize: 12,
    marginTop: 2,
  },
  pickerWrapper: {
    width: "100%",
    borderWidth: 1,
    borderRadius: 8,
    overflow: "hidden",
    height: 40,
    justifyContent: "center",
  },
  pickerContainer: {
    width: "100%",
    borderWidth: 1,
    borderRadius: 8,
    overflow: "hidden",
  },
  scrollViewContainer: {},
  textInput: {
    fontSize: 16,
    borderWidth: 1,
    borderRadius: 8,
  },
  areaTextInput: {
    borderWidth: 1,
    minHeight: 80,
    fontSize: 16,
    textAlignVertical: "top",
    borderRadius: 8,
  },
  dateButton: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    paddingHorizontal: 12,
    borderWidth: 1,
    borderRadius: 8,
  },
  dateButtonLeft: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  dateButtonRight: {
    flexDirection: "row",
    gap: 8,
  },
  dateValue: {
    fontSize: 14,
  },
});
