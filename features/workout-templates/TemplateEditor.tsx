import {useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject} from "react";
import {Keyboard, KeyboardAvoidingView, Platform, ScrollView, Text, TextInput, View} from "react-native";
import {SafeAreaView} from "react-native-safe-area-context";
import {Controller, FormProvider, useForm, useWatch} from "react-hook-form";
import {randomUUID} from "expo-crypto";
import {AppButton} from "@/components/button";
import {useAuth} from "@/context/authContext";
import {useColorTheme} from "@/context/colorThemeContext";
import {AddExerciseModal} from "@/features/create-workout/components/addExerciseModal";
import {CardioBuilder} from "@/features/create-workout/components/cardioBuilder";
import {CircuitBuilder} from "@/features/create-workout/components/circuitBuilder";
import DurationWheelPicker from "@/features/create-workout/components/durationWheelPicker";
import {StrengthBuilder} from "@/features/create-workout/components/strengthBuilder";
import {WorkoutTypePicker} from "@/features/create-workout/components/workoutTypePicker";
import {useExerciseReorderScroll} from "@/hooks/useExerciseReorderScroll";
import {useCreationDraft} from "@/hooks/useCreationDraft";
import {exerciseService} from "@/services/exerciseService";
import {createTemplateDraftStore, projectTemplateDraft, templateDraftToBuilderForm, type CreateTemplateDraftValues} from "@/services/createTemplateDraft";
import {editTemplateDraftStore, type TemplateEditorDraftValues} from "@/services/editTemplateDraft";
import {workoutTemplateService, WorkoutTemplateConflictError, WorkoutTemplatePersistenceError} from "@/services/workoutTemplateService";
import type {CreateWorkoutForm, Exercise} from "@/types/interfaces/types";
import {assertTrackingSelection, catalogTrackingCombinations, ExerciseTrackingError} from "@/utils/exerciseTracking";
import type {WorkoutTemplate} from "@/types/interfaces/workoutTemplatePersistence";
import {MissingTemplateExercisesError, templateToCreateWorkoutForm, workoutToTemplateContent} from "@/utils/workoutTemplates";
import {templateAssert, WorkoutTemplateValidationError} from "@/utils/workoutTemplateValidation";

interface Props {
  ownerId: string;
  template?: WorkoutTemplate;
  closeRequest: RefObject<(() => void) | null>;
  onCancel: (conflict: boolean) => void;
  onSaved: (template: WorkoutTemplate) => void;
}

const missingCatalog = "This template contains exercises that are unavailable in your local catalog.";
async function loadCatalog() {
  return new Map((await exerciseService.getExercises()).map(exercise => [exercise.id, exercise]));
}
const hasCommittedTemplate = async (ownerId: string, values: CreateTemplateDraftValues) =>
  !!await workoutTemplateService.get(ownerId, values.form.id, {includeDeleted: true});
const neverClearOnOpen = async () => false;
const deletedTemplate = "This template is no longer available. Any unfinished draft has been kept.";

function templateMetadata(name: string, description: string) {
  return {name: name.trim(), description: description.trim() || null};
}

function startingWorkoutContent(form: CreateWorkoutForm, name: string) {
  const circuitOrder = [...new Set(form.exercises?.map(exercise => exercise.circuit_id))];
  return workoutToTemplateContent({...form, name, circuit_rounds: form.circuit_rounds?.slice()
    .sort((a, b) => circuitOrder.indexOf(a.id) - circuitOrder.indexOf(b.id))});
}

function editableContentSnapshot(content: WorkoutTemplate["content"]) {
  return JSON.stringify({...content, description: content.description?.trim() || undefined},
    (key, value) => value === null || (key === "notes" && value === "") ? undefined : value);
}

export function TemplateEditor(props: Props) {
  const {template, ownerId, onCancel} = props;
  const {user, sessionKey, isCurrentSession} = useAuth();
  const {theme} = useColorTheme();
  const mounted = useRef(false);
  const [initial, setInitial] = useState<{form: CreateWorkoutForm; catalog: ReadonlyMap<string, Exercise>; template?: WorkoutTemplate}>();
  const [loadError, setLoadError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const reload = () => {
    setInitial(undefined);
    setLoadError("");
    setAttempt(value => value + 1);
  };
  const current = useCallback(() => mounted.current && user?.id === ownerId
    && (!template || template.userId === ownerId) && isCurrentSession(ownerId, sessionKey),
  [user?.id, ownerId, template, isCurrentSession, sessionKey]);

  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  useEffect(() => {
    if (!current()) return;
    let canceled = false;
    const prepare = async () => {
      try {
        const stored = template ? await workoutTemplateService.get(ownerId, template.id) : undefined;
        if (!current() || canceled) return;
        if (template && (!stored || stored.deletedAt !== null || stored.userId !== ownerId || stored.id !== template.id)) {
          setLoadError(deletedTemplate);
          return;
        }
        const catalog = !stored || stored.workoutType !== "cardio" || stored.content.exercises.length
          ? await loadCatalog() : new Map<string, Exercise>();
        if (!current() || canceled) return;
        // Saved rows get stable form-local IDs so a restored metadata-only edit
        // still compares equal to the original workout content after restart.
        let nextId = 0;
        const form: CreateWorkoutForm = stored ? templateToCreateWorkoutForm(stored.content, {
          destinationWorkoutId: `edit-template:${stored.id}`, scheduledDatetime: "2000-01-01T00:00",
          availableExerciseIds: new Set(catalog.keys()), createId: () => `edit-template:${stored.id}:${++nextId}`,
        }) : {
          id: randomUUID(), scheduled_datetime: "", is_completed: 0,
          name: "", description: "", workoutType: "Select workout",
          exercises: [], circuit_rounds: [], cardio_entries: [],
        };
        setInitial({form, catalog, template: stored ?? undefined});
      } catch (error) {
        if (!current() || canceled) return;
        setLoadError(error instanceof MissingTemplateExercisesError ? missingCatalog : "Could not open this template. Try again.");
      }
    };
    void prepare();
    return () => { canceled = true; };
  }, [attempt, current, ownerId, template]);

  if (initial) return <TemplateForm {...props} template={initial.template} defaultValues={initial.form}
    catalog={initial.catalog} current={current} reload={reload} />;
  const cancel = () => onCancel(loadError === deletedTemplate);
  return <EditorSurface onClose={cancel} closeRequest={props.closeRequest}>
    <View style={{padding: theme.spacing.lg}}>
      <Text accessibilityRole="header" style={{color: theme.color.textPrimary, fontFamily: theme.fonts.heading}}>{template ? "Edit Template" : "Create Template"}</Text>
      <Text accessibilityLiveRegion="polite" style={{color: theme.color.textPrimary}}>{loadError || "Loading template…"}</Text>
      {!!loadError && loadError !== deletedTemplate && <AppButton title="Retry" onPress={reload} />}
      <AppButton title="Cancel" onPress={cancel} />
    </View>
  </EditorSurface>;
}

function EditorSurface({onClose, closeRequest, children}: {
  onClose: () => void; closeRequest: Props["closeRequest"]; children: React.ReactNode;
}) {
  const {theme} = useColorTheme();
  useLayoutEffect(() => {
    closeRequest.current = onClose;
    return () => { if (closeRequest.current === onClose) closeRequest.current = null; };
  }, [closeRequest, onClose]);
  return <SafeAreaView edges={["top", "bottom", "left", "right"]} style={{flex: 1, backgroundColor: theme.color.background}}>
    <KeyboardAvoidingView style={{flex: 1}} behavior={Platform.OS === "ios" ? "padding" : "height"}>
      {children}
    </KeyboardAvoidingView>
  </SafeAreaView>;
}

function TemplateForm({ownerId, template, closeRequest, onSaved, onCancel, defaultValues, catalog, current, reload}: Props & {
  defaultValues: CreateWorkoutForm; catalog: ReadonlyMap<string, Exercise>; current: () => boolean;
  reload: () => void;
}) {
  const {theme} = useColorTheme();
  const methods = useForm<CreateWorkoutForm>({defaultValues});
  const {control, getValues} = methods;
  useWatch({control, disabled: !template});
  const exercises = useWatch({control, name: "exercises"}) ?? [];
  const circuits = useWatch({control, name: "circuit_rounds"}) ?? [];
  const type = useWatch({control, name: "workoutType"});
  const [name, setName] = useState(template?.name ?? "");
  const [description, setDescription] = useState(template?.description ?? "");
  const metadataRef = useRef({name, description});
  const [initialDraft] = useState<TemplateEditorDraftValues>(() => ({
    name, description, form: defaultValues,
    edit: template && {templateId: template.id, baseRevision: template.revision, baseRevisionId: template.revisionId},
  }));
  const checkRecovery = useCallback(async (values: TemplateEditorDraftValues, restoring: boolean) => {
    if (!template) return;
    const stored = restoring ? await workoutTemplateService.get(ownerId, template.id) : template;
    if (!stored || stored.deletedAt !== null || stored.userId !== ownerId || stored.id !== template.id) return "deleted";
    if (values.edit?.baseRevision !== stored.revision || values.edit.baseRevisionId !== stored.revisionId ||
        stored.revision !== template.revision || stored.revisionId !== template.revisionId) return "stale";
  }, [ownerId, template]);
  const draft = useCreationDraft(ownerId, initialDraft, template ? editTemplateDraftStore(template.id) : createTemplateDraftStore,
    template ? neverClearOnOpen : hasCommittedTemplate, {
    getValues: () => ({...metadataRef.current, form: getValues(), edit: initialDraft.edit}),
    reset: values => {
      metadataRef.current = {name: values.name, description: values.description};
      setName(values.name);
      setDescription(values.description);
      methods.reset(values === initialDraft ? defaultValues : template
        ? {...defaultValues, ...values.form, description: values.form.description}
        : templateDraftToBuilderForm(values.form));
    },
    subscribe: changed => methods.subscribe({formState: {values: true}, callback: changed}),
  }, template ? checkRecovery : undefined);
  const changeMetadata = (field: "name" | "description", value: string) => {
    metadataRef.current[field] = value;
    if (field === "name") setName(value);
    else setDescription(value);
    draft.changed();
  };
  const formSnapshot = (form: CreateWorkoutForm) => JSON.stringify(template
    ? projectTemplateDraft({name: "", description: "", form}).form : form);
  const [baseline] = useState(() => formSnapshot(defaultValues));
  const [confirm, setConfirm] = useState(false);
  const [saving, setSaving] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [error, setError] = useState("");
  const submitting = useRef(false);
  const reorder = useExerciseReorderScroll(exercises.map(exercise => exercise.id));
  const follow = (id: string) => reorder.followExercise(id, (getValues("exercises") ?? []).map(exercise => exercise.id));
  const contentChanged = () => formSnapshot(getValues()) !== baseline;
  const editContent = (form: CreateWorkoutForm) => {
    if (!template || formSnapshot(form) === baseline) return undefined;
    const content = startingWorkoutContent(form, form.name);
    const original = startingWorkoutContent(defaultValues, defaultValues.name);
    if (editableContentSnapshot(content) === editableContentSnapshot(original)) return undefined;
    return {...content,
      description: form.description?.trim() === defaultValues.description?.trim()
        ? template.content.description : form.description?.trim() || undefined,
      duration: form.duration === defaultValues.duration ? template.content.duration : form.duration,
    };
  };
  const hasMetadataChanges = (metadata: ReturnType<typeof templateMetadata>) => {
    const original = templateMetadata(template?.name ?? "", template?.description ?? "");
    return metadata.name !== original.name || metadata.description !== original.description;
  };
  const dirty = () => {
    const values = metadataRef.current;
    if (!template) return !!(values.name || values.description || contentChanged());
    if (hasMetadataChanges(templateMetadata(values.name, values.description))) return true;
    try {
      return !!editContent(getValues());
    } catch {
      // Invalid edits still need validation on save and protection on cancel.
      return true;
    }
  };
  const hasMeaningfulChanges = !!template && dirty();
  const cancel = () => {
    if (submitting.current || draft.busy || !current()) return;
    Keyboard.dismiss();
    if (confirm) setConfirm(false);
    else if (dirty()) setConfirm(true);
    else onCancel(conflict || draft.status.kind === "blocked");
  };
  const save = async () => {
    if (submitting.current || conflict || confirm || draft.busy || !current()) return;
    if (template && !dirty()) return;
    const values = metadataRef.current;
    const metadata = templateMetadata(values.name, values.description);
    if (!metadata.name) { setError("Enter a template name."); return; }
    submitting.current = true;
    Keyboard.dismiss();
    setSaving(true);
    setError("");
    draft.flush();
    let committed = false;
    try {
      const form = getValues();
      const editedContent = editContent(form);
      if (!template) {
        templateAssert(form.workoutType !== "Select workout", "Workout type", "Select a workout type.");
        if (form.workoutType === "cardio") {
          templateAssert(form.cardio_entries?.length, "Cardio", "Add at least one cardio activity.");
        } else {
          templateAssert(form.exercises?.length, "Exercises", "Add at least one exercise.");
        }
      }
      const content = template ? editedContent ?? template.content : {
        ...startingWorkoutContent(form, form.name.trim() || metadata.name),
        description: form.description?.trim() || undefined,
      };
      if (content.exercises.length) {
        const latestCatalog = await loadCatalog();
        if (!current()) return;
        if (content.exercises.some(exercise => !exercise.exercise_id || !latestCatalog.has(exercise.exercise_id))) {
          setError(missingCatalog);
          return;
        }
        if (!template || editedContent) for (const exercise of content.exercises) {
          assertTrackingSelection(exercise.exercise_name, exercise.validUnits,
            catalogTrackingCombinations(latestCatalog.get(exercise.exercise_id!)), exercise.sets);
        }
      }
      if (!current()) return;
      const updated = template
        ? await workoutTemplateService.update(ownerId, template.id, template.revision, {
          ...metadata, ...(editedContent ? {content: editedContent} : {}),
        }, current)
        : await workoutTemplateService.create(ownerId, {id: form.id, ...metadata, content}, current);
      committed = true;
      if (current()) await draft.onCommitted();
      if (current()) onSaved(updated);
    } catch (cause) {
      if (!current()) return;
      if (template && (cause instanceof WorkoutTemplateConflictError || (cause instanceof WorkoutTemplatePersistenceError && cause.code === "NOT_FOUND"))) {
        setConflict(true);
        setError(cause instanceof WorkoutTemplateConflictError
          ? "This template changed while you were editing. Discard your edits and reopen the latest version from the library."
          : "This template is no longer available. Your unfinished edits can still be backed up.");
      } else setError(cause instanceof ExerciseTrackingError ? cause.message : cause instanceof WorkoutTemplateValidationError
        ? `Review the template before saving. ${cause.message}`
        : "Could not save the template. Try again.");
    } finally {
      if (!committed && current()) { submitting.current = false; setSaving(false); }
    }
  };

  const text = {color: theme.color.textPrimary, fontFamily: theme.fonts.body};
  const input = {...text, padding: theme.spacing.md, minHeight: theme.spacing.inputHeight, borderWidth: 1,
    borderRadius: 8, borderColor: theme.color.border, backgroundColor: theme.color.input};
  const showStrength = type === "strength" || template?.content.exercises.some(exercise => exercise.group_type !== "circuit");
  const discard = async () => {
    if (!current() || submitting.current || draft.busy) return;
    if (await draft.discard()) {
      if (current()) onCancel(conflict);
    }
  };
  const warning = !!draft.warning &&
    <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={{color: theme.color.textDanger}}>{draft.warning}</Text>;
  if (draft.status.kind !== "ready") {
    const kind = draft.status.kind;
    const blocked = draft.status.kind === "blocked" ? draft.status.reason : undefined;
    return <EditorSurface onClose={cancel} closeRequest={closeRequest}>
      <View style={{padding: theme.spacing.lg, gap: theme.spacing.md}}>
        <Text accessibilityRole="header" style={[text, {fontFamily: theme.fonts.heading, fontSize: 22}]}>{template ? "Edit Template" : "Create Template"}</Text>
        <Text accessibilityLiveRegion="polite" style={text}>
          {kind === "offer" ? "Recover unfinished template?"
            : blocked === "deleted" ? deletedTemplate
            : blocked === "stale" ? "This template changed since the draft was created. You can keep the draft by canceling, or discard it and open the current template."
            : kind === "invalid" ? "This draft is invalid or uses an unsupported version."
            : kind === "unavailable" ? "Could not check for a saved template draft." : "Checking for an unfinished template…"}
        </Text>
        {draft.status.kind === "offer" && !!draft.status.values.name.trim() && <Text style={text}>{draft.status.values.name}</Text>}
        {kind === "offer" && <AppButton title="Restore Draft" disabled={draft.busy} onPress={draft.restore} />}
        {(kind === "offer" || kind === "invalid") &&
          <AppButton title="Discard Draft" disabled={draft.busy} onPress={() => { void draft.discard(); }} />}
        {blocked === "stale" && <AppButton title="Discard Draft and Open Current Template" disabled={draft.busy}
          onPress={async () => { if (await draft.discard() && current()) reload(); }} />}
        {kind === "unavailable" && <>
          <AppButton title="Retry" onPress={draft.retry} />
          {!template && <AppButton title="Continue Without Recovery" onPress={draft.continueWithoutRecovery} />}
        </>}
        {warning}
        <AppButton title="Cancel" disabled={draft.busy} onPress={cancel} />
      </View>
    </EditorSurface>;
  }
  return <EditorSurface onClose={cancel} closeRequest={closeRequest}>
    <FormProvider {...methods}>
      <View style={{flex: 1, paddingHorizontal: theme.spacing.screenPadding, display: confirm ? "none" : "flex"}}>
        <Text accessibilityRole="header" style={[text, {fontFamily: theme.fonts.heading, fontSize: 22, paddingVertical: theme.spacing.md}]}>{template ? "Edit Template" : "Create Template"}</Text>
        <ScrollView ref={reorder.scrollRef} innerViewRef={reorder.contentRef} onLayout={reorder.onViewportLayout}
          onScroll={reorder.onScroll} onTouchStart={reorder.cancelFollow} onScrollBeginDrag={reorder.cancelFollow}
          scrollEventThrottle={16} keyboardShouldPersistTaps="handled" contentContainerStyle={{gap: theme.spacing.lg, paddingBottom: theme.spacing.lg}}>
          <View pointerEvents={saving ? "none" : "auto"} accessibilityElementsHidden={saving} importantForAccessibility={saving ? "no-hide-descendants" : "auto"} style={{gap: theme.spacing.sm}}>
            <Text style={text}>Template name (required)</Text>
            <TextInput accessibilityLabel="Template name" style={input} value={name} onChangeText={value => changeMetadata("name", value)} editable={!saving} />
            <Text style={text}>Template description</Text>
            <TextInput accessibilityLabel="Template description" style={input} value={description} onChangeText={value => changeMetadata("description", value)} editable={!saving} multiline />
            <Text style={text}>Starting workout name</Text>
            <Controller control={control} name="name" render={({field}) =>
              <TextInput accessibilityLabel="Starting workout name" style={input} value={field.value}
                placeholder={template ? undefined : "Defaults to template name"} placeholderTextColor={theme.color.textSecondary}
                onChangeText={field.onChange} editable={!saving} />} />
            <Text style={text}>Starting workout description</Text>
            <Controller control={control} name="description" render={({field}) =>
              <TextInput accessibilityLabel="Starting workout description" style={input} value={field.value}
                onChangeText={field.onChange} editable={!saving} multiline />} />
            {!template && <WorkoutTypePicker errors={{}} confirmContentReset />}
            {type === "circuit" || circuits.length > 0
              ? <CircuitBuilder templateEditing trackingCatalog={catalog} onExerciseMoved={follow} onExerciseLayout={reorder.onExerciseLayout}
                renderAddExercise={showStrength ? append => <AddExerciseModal WorkoutControl={control} appendExercise={append} /> : undefined} />
              : showStrength && <StrengthBuilder templateEditing trackingCatalog={catalog} onExerciseMoved={follow} onExerciseLayout={reorder.onExerciseLayout} />}
            {(type === "cardio" || type === "strength" || (template && (type !== "circuit" || template.content.cardio_entries.length > 0))) &&
              <CardioBuilder templateEditing isFinisher={type !== "cardio"} />}
            {(template || type !== "Select workout") && <DurationWheelPicker />}
          </View>
        </ScrollView>
        {!!error && <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={{color: theme.color.textDanger}}>{error}</Text>}
        {!confirm && warning}
        <AppButton title={saving ? "Saving…" : template ? "Save Changes" : "Save Template"} onPress={save}
          disabled={saving || conflict || (!!template && !hasMeaningfulChanges)} />
        <AppButton title="Cancel" onPress={cancel} disabled={saving} />
      </View>
      {confirm && <View accessibilityViewIsModal onAccessibilityEscape={cancel} style={{flex: 1, justifyContent: "center", padding: theme.spacing.xl}}>
        <Text accessibilityRole="header" style={[text, {fontSize: 22}]}>Unsaved Changes</Text>
        <Text style={text}>Discard your unsaved template changes?</Text>
        {warning}
        <AppButton title="Continue Editing" onPress={cancel} disabled={draft.busy} />
        <AppButton title="Discard Changes" onPress={discard} disabled={draft.busy} />
      </View>}
    </FormProvider>
  </EditorSurface>;
}
