import { useLayoutEffect, useRef, useState } from "react";
import { Modal, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { useFormContext } from "react-hook-form";
import { AppButton } from "@/components/button";
import { useAuth } from "@/context/authContext";
import { useColorTheme } from "@/context/colorThemeContext";
import { exerciseService } from "@/services/exerciseService";
import { workoutTemplateService } from "@/services/workoutTemplateService";
import type { Workout } from "@/types/interfaces/types";
import { workoutToTemplateContent } from "@/utils/workoutTemplates";
import { WorkoutTemplateValidationError } from "@/utils/workoutTemplateValidation";
import { ExerciseTrackingError } from "@/utils/exerciseTracking";

interface Props {
  workoutId: string;
  ownerId: string;
}

export function SaveAsTemplate(props: Props) {
  const { user, sessionKey, isCurrentSession } = useAuth();
  if (!user || user.id !== props.ownerId) return null;
  return <TemplateAction key={JSON.stringify([user.id, sessionKey, props.workoutId])}
    {...props} isCurrentSession={() => isCurrentSession(user.id, sessionKey)} />;
}

function TemplateAction({ workoutId, ownerId, isCurrentSession }: Props & { isCurrentSession: () => boolean }) {
  const { getValues } = useFormContext<Workout>();
  const { theme } = useColorTheme();
  const active = useRef(false);
  const submitting = useRef(false);
  const [visible, setVisible] = useState(false);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);

  useLayoutEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);

  const isCurrent = () => active.current && isCurrentSession()
    && getValues("id") === workoutId && getValues("user_id") === ownerId;

  const open = () => {
    if (!isCurrent() || submitting.current) return;
    setName(getValues("name") ?? "");
    setDescription("");
    setError("");
    setSaved(false);
    setVisible(true);
  };
  const dismiss = () => { if (!submitting.current) setVisible(false); };

  const save = async () => {
    if (!visible || submitting.current || !isCurrent()) return;
    const templateName = name.trim();
    if (!templateName) {
      setError("Enter a template name.");
      return;
    }
    submitting.current = true;
    setSaving(true);
    setError("");
    try {
      const content = workoutToTemplateContent(getValues());
      if (content.exercises.length) {
        const catalog = new Set((await exerciseService.getExercises()).map(exercise => exercise.id));
        if (!isCurrent()) return;
        if (content.exercises.some(exercise => !exercise.exercise_id || !catalog.has(exercise.exercise_id))) {
          setError("This workout contains exercises that are unavailable in your local catalog.");
          return;
        }
      }
      if (!isCurrent()) return;
      await workoutTemplateService.create(ownerId, { name: templateName, description: description.trim() || null, content }, isCurrent);
      if (isCurrent()) {
        setVisible(false);
        setSaved(true);
      }
    } catch (cause) {
      if (isCurrent()) setError(cause instanceof ExerciseTrackingError ? cause.message : cause instanceof WorkoutTemplateValidationError
        ? "This workout contains invalid or unsupported template content."
        : "Could not save the template. Try again.");
    } finally {
      if (isCurrent()) {
        submitting.current = false;
        setSaving(false);
      }
    }
  };

  const text = { color: theme.color.textPrimary, fontFamily: theme.fonts.body };
  const input = [styles.input, text, { backgroundColor: theme.color.input, borderColor: theme.color.border }];
  return (
    <View>
      <AppButton title="Save as Template" onPress={open} />
      {saved && <Text accessibilityLiveRegion="polite" style={text}>Template saved.</Text>}
      {visible && <Modal transparent animationType="fade" visible onRequestClose={dismiss}>
        <ScrollView style={styles.overlay} contentContainerStyle={styles.center} keyboardShouldPersistTaps="handled">
          <View accessibilityViewIsModal onAccessibilityEscape={dismiss}
            style={[styles.dialog, { backgroundColor: theme.color.surface, padding: theme.spacing.xl, gap: theme.spacing.sm }]}>
            <Text accessibilityRole="header" style={[text, { fontFamily: theme.fonts.heading, fontSize: 22 }]}>Save as Template</Text>
            <Text style={text}>Template name (required)</Text>
            <TextInput accessibilityLabel="Template name" style={input} value={name} onChangeText={setName} editable={!saving} />
            <Text style={text}>Template description (optional)</Text>
            <TextInput accessibilityLabel="Template description" style={input} value={description} onChangeText={setDescription} editable={!saving} multiline />
            {!!error && <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={{ color: theme.color.textDanger }}>{error}</Text>}
            <AppButton title={saving ? "Saving template…" : "Save Template"} onPress={save} disabled={saving} />
            <AppButton title="Cancel" onPress={dismiss} disabled={saving} />
          </View>
        </ScrollView>
      </Modal>}
    </View>
  );
}

const styles = StyleSheet.create({
  overlay: { flex: 1, backgroundColor: "rgba(0,0,0,0.6)" },
  center: { flexGrow: 1, justifyContent: "center", alignItems: "center", padding: 16 },
  dialog: { width: "100%", maxWidth: 420, borderRadius: 16 },
  input: { minHeight: 44, borderWidth: 1, borderRadius: 8, padding: 10 },
});
