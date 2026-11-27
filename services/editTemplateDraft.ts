import AsyncStorage from "@react-native-async-storage/async-storage";
import {CreationDraftStore} from "./creationDraftStore";
import {projectTemplateDraft, validateTemplateDraft, type CreateTemplateDraftValues} from "./createTemplateDraft";

type EditIdentity = {templateId: string; baseRevision: number; baseRevisionId: string};

export type TemplateEditorDraftValues = CreateTemplateDraftValues & {edit?: EditIdentity};

export const editTemplateDraftKey = (ownerId: string, templateId: string) =>
  `edit-template-recovery:v1:${encodeURIComponent(ownerId)}:${encodeURIComponent(templateId)}`;

const stores = new Map<string, CreationDraftStore<TemplateEditorDraftValues>>();

export function editTemplateDraftStore(templateId: string) {
  const existing = stores.get(templateId);
  if (existing) return existing;
  const store = new CreationDraftStore<TemplateEditorDraftValues>(
    AsyncStorage,
    ownerId => editTemplateDraftKey(ownerId, templateId),
    values => ({...projectTemplateDraft(values), edit: values.edit}),
    (values, ownerId) => {
      validateTemplateDraft(values, ownerId);
      const edit = values.edit;
      if (edit?.templateId !== templateId || !Number.isSafeInteger(edit.baseRevision) ||
          edit.baseRevision < 1 || typeof edit.baseRevisionId !== "string" || !edit.baseRevisionId.trim() ||
          values.form.workoutType === "Select workout") {
        throw new Error("Invalid Edit Template draft identity");
      }
    },
  );
  stores.set(templateId, store);
  return store;
}
