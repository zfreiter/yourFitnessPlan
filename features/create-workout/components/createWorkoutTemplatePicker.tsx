import { useCallback, useRef, useState } from "react";
import { ActivityIndicator, Modal, ScrollView, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useFocusEffect } from "expo-router";
import * as Crypto from "expo-crypto";
import { useFormContext } from "react-hook-form";
import { AppButton } from "@/components/button";
import { useColorTheme } from "@/context/colorThemeContext";
import { TemplatePreview, templateSummary } from "@/features/workout-templates/TemplatePreview";
import { useSessionLifetime } from "@/hooks/useSessionLifetime";
import { exerciseService } from "@/services/exerciseService";
import { workoutTemplateService, WorkoutTemplateStoredDataError } from "@/services/workoutTemplateService";
import type { CreateWorkoutForm } from "@/types/interfaces/types";
import type { WorkoutTemplate } from "@/types/interfaces/workoutTemplatePersistence";
import { parseScheduledDate } from "@/utils/scheduledDate";
import { WorkoutTemplateValidationError } from "@/utils/workoutTemplateValidation";
import { MissingTemplateExercisesError, templateToCreateWorkoutForm } from "@/utils/workoutTemplates";
import { assertTrackingSelection, catalogTrackingCombinations, ExerciseTrackingError } from "@/utils/exerciseTracking";

type Listing = Awaited<ReturnType<typeof workoutTemplateService.listForLibrary>>;

function hasWorkoutContent(form: CreateWorkoutForm) {
  return Boolean(form.name?.trim() || form.description?.trim() || form.duration ||
    form.perceived_effort !== "easy" || form.is_completed || form.completed_at ||
    form.exercises?.length || form.cardio_entries?.length || form.circuit_rounds?.length);
}

export function CreateWorkoutTemplatePicker({ ownerId, onApply }: {
  ownerId: string;
  onApply: (form: CreateWorkoutForm) => void;
}) {
  const { theme } = useColorTheme();
  const { getValues } = useFormContext<CreateWorkoutForm>();
  const isCurrentSession = useSessionLifetime();
  const [open, setOpen] = useState(false);
  const [listing, setListing] = useState<Listing | null>(null);
  const [selected, setSelected] = useState<WorkoutTemplate | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const focused = useRef(false);
  const request = useRef(0);
  const applying = useRef(false);

  const invalidate = useCallback(() => {
    request.current++;
    applying.current = false;
  }, []);

  useFocusEffect(useCallback(() => {
    focused.current = true;
    setOpen(false);
    return () => {
      focused.current = false;
      invalidate();
    };
  }, [invalidate]));

  const current = (ticket: number) =>
    focused.current && isCurrentSession() && ticket === request.current;

  const load = async () => {
    if (!focused.current || !isCurrentSession()) return;
    const ticket = ++request.current;
    setOpen(true);
    setListing(null);
    setSelected(null);
    setConfirming(false);
    setErrorMessage(null);
    setBusy(true);
    try {
      const result = await workoutTemplateService.listForLibrary(ownerId);
      if (current(ticket)) setListing(result);
    } catch {
      if (current(ticket)) setErrorMessage("Could not load your templates. Please try again.");
    } finally {
      if (current(ticket)) setBusy(false);
    }
  };

  const back = () => {
    invalidate();
    setBusy(false);
    setErrorMessage(null);
    if (confirming) setConfirming(false);
    else if (selected) setSelected(null);
    else setOpen(false);
  };

  const apply = async () => {
    if (!selected || selected.userId !== ownerId || applying.current ||
      !focused.current || !isCurrentSession()) return;
    if (!confirming && hasWorkoutContent(getValues())) {
      setErrorMessage(null);
      setConfirming(true);
      return;
    }

    const ticket = ++request.current;
    applying.current = true;
    setBusy(true);
    setErrorMessage(null);
    try {
      const template = await workoutTemplateService.get(ownerId, selected.id);
      if (!current(ticket)) return;
      if (!template || template.userId !== ownerId ||
        template.revision !== selected.revision || template.revisionId !== selected.revisionId) {
        setErrorMessage("This template changed or is unavailable. Go back and refresh templates to preview it again.");
        return;
      }
      const catalog = template.content.exercises.length ? await exerciseService.getExercises() : [];
      if (!current(ticket)) return;
      const catalogById = new Map(catalog.map(exercise => [exercise.id, exercise]));
      const { id, scheduled_datetime } = getValues();
      if (!parseScheduledDate(scheduled_datetime)) {
        setErrorMessage("Choose a valid workout date and time before using a template.");
        return;
      }
      const form = templateToCreateWorkoutForm(template.content, {
        destinationWorkoutId: id,
        scheduledDatetime: scheduled_datetime,
        availableExerciseIds: new Set(catalogById.keys()),
        createId: Crypto.randomUUID,
      });
      for (const exercise of form.exercises ?? []) {
        assertTrackingSelection(exercise.exercise_name, exercise.validUnits,
          catalogTrackingCombinations(catalogById.get(exercise.exercise_id)), exercise.sets);
      }
      onApply(form);
      setOpen(false);
    } catch (error) {
      if (!current(ticket)) return;
      if (error instanceof MissingTemplateExercisesError) {
        setErrorMessage("This template needs exercises that are unavailable in your local catalog.");
      } else if (error instanceof ExerciseTrackingError) {
        setErrorMessage(error.message);
      } else if (error instanceof WorkoutTemplateStoredDataError || error instanceof WorkoutTemplateValidationError) {
        setErrorMessage("This template is damaged or uses an unsupported format.");
      } else {
        setErrorMessage("Could not apply this template. Please try again.");
      }
    } finally {
      if (current(ticket)) {
        applying.current = false;
        setBusy(false);
      }
    }
  };

  const text = { color: theme.color.textPrimary, fontSize: 16 };
  return <>
    <AppButton title="Use Template" onPress={() => { void load(); }} />
    {open && <Modal visible animationType="slide" onRequestClose={back}>
      <SafeAreaView style={{ flex: 1, backgroundColor: theme.color.background, padding: theme.spacing.screenPadding }}>
        <Text accessibilityRole="header" style={{ ...text, fontSize: 22 }}>
          {confirming ? "Replace workout draft?" : selected?.name ?? "Choose a workout template"}
        </Text>
        <ScrollView contentContainerStyle={{ gap: theme.spacing.md, paddingVertical: theme.spacing.md }}>
          {busy && <ActivityIndicator accessibilityLabel={selected ? "Applying template" : "Loading templates"} color={theme.color.accent} />}
          {errorMessage && <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={text}>{errorMessage}</Text>}
          {confirming ? <Text style={text}>Using this template will replace the current workout details and exercises. Your scheduled date and time will stay the same.</Text>
            : selected ? <TemplatePreview template={selected} />
            : <>
              {listing?.hasUnavailableTemplates && <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={text}>
                Some saved templates could not be loaded. Their saved data has been preserved.
              </Text>}
              {listing && !listing.templates.length && !listing.hasUnavailableTemplates && <Text style={text}>No templates available.</Text>}
              {listing?.templates.map(template => <View key={template.id}>
                <Text style={text}>{templateSummary(template)}</Text>
                <AppButton title={`Preview ${template.name}`} onPress={() => {
                  setErrorMessage(null);
                  setSelected(template);
                }} />
              </View>)}
            </>}
        </ScrollView>
        {selected
          ? <AppButton title={confirming ? "Replace and apply template" : "Apply template"} disabled={busy} onPress={() => { void apply(); }} />
          : <AppButton title="Refresh templates" disabled={busy} onPress={() => { void load(); }} />}
        <AppButton title={confirming ? "Cancel replacement" : selected ? "Back to templates" : "Cancel template selection"} onPress={back} />
      </SafeAreaView>
    </Modal>}
  </>;
}
