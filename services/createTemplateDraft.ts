import AsyncStorage from "@react-native-async-storage/async-storage";
import type {CreateWorkoutForm} from "@/types/interfaces/types";
import {CreationDraftStore} from "./creationDraftStore";
import {createWorkoutDraftValues, validateCreationForm} from "./createWorkoutDraft";

type TemplateStartingForm = Omit<CreateWorkoutForm, "scheduled_datetime" | "is_completed" | "completed_at" | "perceived_effort">;

export type CreateTemplateDraftValues = {
  name: string;
  description: string;
  form: TemplateStartingForm;
};

export const createTemplateDraftKey = (ownerId: string) => `create-template-recovery:v1:${ownerId}`;

// The shared builders use a workout form. Templates have no schedule or completion state.
export const templateDraftToBuilderForm = (form: TemplateStartingForm): CreateWorkoutForm =>
  ({...form, scheduled_datetime: "", is_completed: 0});

export function projectTemplateDraft({name, description, form}: CreateTemplateDraftValues): CreateTemplateDraftValues {
  const {scheduled_datetime, is_completed, completed_at, perceived_effort, ...startingForm} =
    createWorkoutDraftValues(templateDraftToBuilderForm(form));
  return {name, description, form: startingForm};
}

export function validateTemplateDraft(values: CreateTemplateDraftValues, ownerId: string) {
  if (typeof values?.name !== "string" || typeof values.description !== "string" ||
      !values.form || !["Select workout", "strength", "cardio", "circuit"].includes(values.form.workoutType)) {
    throw new Error("Invalid template draft");
  }
  validateCreationForm(templateDraftToBuilderForm(values.form), ownerId);
}

export const createTemplateDraftStore = new CreationDraftStore(
  AsyncStorage,
  createTemplateDraftKey,
  projectTemplateDraft,
  validateTemplateDraft,
);
