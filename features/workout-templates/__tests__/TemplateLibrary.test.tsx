import React from "react";
import AsyncStorage from "@react-native-async-storage/async-storage";
import TestRenderer, {act} from "react-test-renderer";
import {workoutTemplateService as service, WorkoutTemplateConflictError} from "@/services/workoutTemplateService";
import {exerciseService} from "@/services/exerciseService";
import {AppButton} from "@/components/button";
import TemplateLibrary from "../TemplateLibrary";
import {templateToCreateWorkoutForm, workoutToTemplateContent} from "@/utils/workoutTemplates";
import {recoveryFixture} from "@/test-utils/workoutRecoveryFixture";
import type {WorkoutTemplate} from "@/types/interfaces/workoutTemplatePersistence";
import type {Exercise, WorkoutExercise} from "@/types/interfaces/types";
import {validateWorkoutTemplateContent} from "@/utils/workoutTemplateValidation";
import {createTemplateDraftKey} from "@/services/createTemplateDraft";
import {editTemplateDraftKey} from "@/services/editTemplateDraft";
import {createWorkoutDraftKey} from "@/services/createWorkoutDraft";
import {getDB} from "@/services/database";
import {notifyTemplateLibraryChanged} from "@/services/workoutTemplateLibraryChanges";
import {syncService} from "@/services/syncService";

let mockUser: any = {id: "owner"}, mockSession = 1, mockMode = "light";
const mockCurrentSession = (owner: string, key: number) => mockUser?.id === owner && mockSession === key;
const mockAppState = new Set<(state: string) => void>();
jest.mock("@/context/authContext", () => ({useAuth: () => ({
  user: mockUser, sessionKey: mockSession, isCurrentSession: mockCurrentSession,
})}));
jest.mock("@/context/colorThemeContext", () => ({useColorTheme: () => {
  const {tokens} = require("@/utils/colorTheme");
  return {theme: {color: tokens[mockMode], spacing: tokens.spacing, fonts: tokens.fonts}};
}}));
jest.mock("expo-router", () => ({useFocusEffect: (callback: any) => require("react").useEffect(callback, [callback])}));
jest.mock("expo-crypto", () => ({randomUUID: () => require("crypto").randomUUID()}));
jest.mock("@/services/database", () => ({getDB: jest.fn()}));
jest.mock("@/services/syncService", () => ({syncService: {sync: jest.fn()}}));
jest.mock("@/services/exerciseService", () => ({exerciseService: {getExercises: jest.fn()}}));
jest.mock("@/services/workoutTemplateService", () => {
  const actual = jest.requireActual("@/services/workoutTemplateService");
  return {...actual, workoutTemplateService: {listForLibrary: jest.fn(), duplicate: jest.fn(), delete: jest.fn(), update: jest.fn(), create: jest.fn(), get: jest.fn()}};
});
jest.mock("@expo/vector-icons", () => ({Ionicons: () => null}));
jest.mock("@expo/vector-icons/Ionicons", () => () => null);
jest.mock("@expo/vector-icons/MaterialIcons", () => () => null);
jest.mock("@expo/vector-icons/AntDesign", () => () => null);
jest.mock("@react-native-picker/picker", () => {
  const React = require("react");
  const Picker = Object.assign((props: any) => React.createElement("Picker", props), {Item: "PickerItem"});
  return {Picker};
});
jest.mock("@/features/create-workout/components/durationWheelPicker", () => () => null);
jest.mock("@/features/create-workout/components/addExerciseModal", () => ({
  AddExerciseModal: ({appendExercise}: any) => {
    const {AppButton} = require("@/components/button");
    const {getValues} = require("react-hook-form").useFormContext();
    return <AppButton title="Select standalone exercise" onPress={() => appendExercise(mockNewExercise(
      getValues("id"), getValues("exercises")?.length ? undefined : "First movement",
    ))} />;
  },
}));
jest.mock("@/features/create-workout/components/addCircuitModal/circuitExercisePicker", () => ({
  CircuitExercisePicker: ({append, workoutId}: any) => {
    const {AppButton} = require("@/components/button");
    return <AppButton title="Select circuit exercise" onPress={() => append(mockNewExercise(workoutId))} />;
  },
}));
jest.mock("react-native", () => {
  const React = require("react");
  return ({
  View: "View", Text: "Text", Pressable: "Pressable", ActivityIndicator: "ActivityIndicator", Modal: "Modal", ScrollView: "ScrollView",
  TextInput: "TextInput", Switch: "Switch", KeyboardAvoidingView: "KeyboardAvoidingView", Platform: {OS: "android"},
  StyleSheet: {create: (value: unknown) => value}, Keyboard: {dismiss: jest.fn()}, Alert: {alert: jest.fn()},
  AccessibilityInfo: {setAccessibilityFocus: jest.fn()}, findNodeHandle: () => 1,
  AppState: {addEventListener: (_event: string, listener: (state: string) => void) => {
    mockAppState.add(listener);
    return {remove: () => mockAppState.delete(listener)};
  }},
  FlatList: ({data, renderItem, ListHeaderComponent, ListEmptyComponent}: any) => <>{ListHeaderComponent}{data.length ? data.map((item: any) => <React.Fragment key={item.id}>{renderItem({item})}</React.Fragment>) : ListEmptyComponent}</>,
}); });
jest.mock("react-native-safe-area-context", () => ({SafeAreaView: "SafeAreaView"}));

let tree: TestRenderer.ReactTestRenderer;
const mockNewExercise = (workoutId: string, name = "Added movement", id = require("crypto").randomUUID()): WorkoutExercise => ({
  id, workout_id: workoutId, exercise_id: "catalog", exercise_name: name,
  exercise_order: 0, validUnits: ["reps"], sets: [{id: `${id}-set`, workout_exercise_id: id, reps: 12,
    set_order: 1, is_warmup: 0, is_max: 0}],
});
const fixture = (type: "strength" | "cardio" | "circuit" = "strength", id = "template"): WorkoutTemplate => ({
  id, userId: mockUser.id, name: `${type} library`, description: "Library notes", workoutType: type, payloadVersion: 1,
  content: workoutToTemplateContent(recoveryFixture(type)), revision: 4, revisionId: "revision", serverRevision: null,
  createdAt: "2035-01-01T00:00:00.000Z", updatedAt: "2035-01-01T00:00:00.000Z", deletedAt: null,
});
const listing = (templates: WorkoutTemplate[] = [], hasUnavailableTemplates = false) => ({templates, hasUnavailableTemplates});
const deferred = () => { let resolve!: (value: any) => void, reject!: (reason: any) => void; const promise = new Promise<any>((yes, no) => { resolve = yes; reject = no; }); return {promise, resolve, reject}; };
const text = () => tree.root.findAllByType("Text" as any).map(node => [node.props.children].flat(Infinity).join("")).join(" ");
const button = (label: string) => tree.root.findByProps({accessibilityLabel: label});
const press = async (label: string) => { await act(async () => { button(label).props.onPress(); }); };
const render = async () => { await act(async () => { tree = TestRenderer.create(<TemplateLibrary />); }); };
const rerender = async () => { await act(async () => { tree.update(<TemplateLibrary />); }); };
beforeEach(() => {
  jest.clearAllMocks(); mockUser = {id: "owner"}; mockSession = 1; mockMode = "light";
  jest.mocked(service.listForLibrary).mockResolvedValue(listing([]));
  jest.mocked(service.duplicate).mockResolvedValue(fixture()); jest.mocked(service.delete).mockResolvedValue(fixture());
  jest.mocked(exerciseService.getExercises).mockReset().mockResolvedValue([{
    id: "catalog", validUnits: ["reps", "weight", "time", "distance"],
    unitCombinations: [["reps", "weight", "time", "distance"], ["reps"], ["reps", "weight"]],
  } as Exercise]);
  jest.mocked(service.update).mockReset();
  jest.mocked(service.create).mockReset();
  jest.mocked(service.get).mockReset().mockResolvedValue(null);
});
afterEach(async () => { await act(async () => tree?.unmount()); });

const appButton = (label: string) => tree.root.findAllByType(AppButton).find(node => node.props.title === label)!;
const appPress = async (label: string) => { await act(async () => { appButton(label).props.onPress(); }); };
const change = async (label: string, value: string) => {
  const input = tree.root.findAllByType("TextInput" as any).find(node => node.props.accessibilityLabel === label)!;
  await act(async () => input.props.onChangeText(value));
};
const edit = async (row: WorkoutTemplate) => {
  jest.mocked(service.listForLibrary).mockResolvedValue(listing([row]));
  jest.mocked(service.get).mockImplementation(async (owner, id) => owner === row.userId && id === row.id ? row : null);
  await render();
  await press(`Preview ${row.name}`);
  await press("Edit Template");
};
const back = async () => {
  await act(async () => tree.root.findAllByType("Modal" as any).find(node => node.props.visible)!.props.onRequestClose());
};
const currentUpdate = () => jest.mocked(service.update).mock.calls.at(-1)!;
const editedContent = () => {
  const content = currentUpdate()[3].content;
  validateWorkoutTemplateContent(content);
  return content;
};
function commitEdits(row: WorkoutTemplate) {
  jest.mocked(service.update).mockImplementation(async (_owner, _id, _revision, input) => {
    const content = input.content ?? row.content;
    validateWorkoutTemplateContent(content);
    const updated = {...row, name: input.name ?? row.name, description: input.description ?? null, revision: row.revision + 1, content};
    jest.mocked(service.listForLibrary).mockResolvedValue(listing([updated]));
    return updated;
  });
}

const choose = async (label: string, value: string) => {
  await act(async () => tree.root.findByProps({accessibilityLabel: label}).props.onValueChange(value));
};
const pressText = async (label: string) => {
  await act(async () => tree.root.findAllByType("Pressable" as any).find(node =>
    node.findAllByType("Text" as any).some(child => child.props.children === label))!.props.onPress());
};
async function openCreate(type?: "strength" | "cardio" | "circuit") {
  await render();
  await press("Create Template");
  if (type) await choose("Workout type", type);
}

async function fillScratch(type: WorkoutTemplate["workoutType"]) {
  await change("Template name", " Library name ");
  await change("Template description", "Library notes");
  await change("Starting workout name", "Workout name");
  await change("Starting workout description", "Workout notes");
  if (type === "strength") {
    await appPress("Select standalone exercise");
    await appPress("Select standalone exercise");
    await press("Superset with next exercise");
    await press("First movement: reps + weight");
    await change("Set 1 weight", "35");
  } else if (type === "cardio") {
    await pressText("+ Cardio");
    await pressText("Bike");
    await pressText("+ cardio");
    await choose("Cardio mode", "intervals");
    await change("Cardio distance", "3.5");
    await change("Interval 1 work duration", "55");
    await appPress("Add interval");
    await change("Interval 2 work duration", "65");
  } else {
    await pressText("+ Circuit");
    await appPress("Select circuit exercise");
    await appPress("Select circuit exercise");
    await pressText("Add circuit");
    await change("Circuit 1 Rounds", "5");
    await change("Circuit 1 Rest after round (seconds)", "90");
  }
  if (type !== "cardio") {
    const remove = tree.root.findAllByProps({accessibilityLabel: "Remove set 1"}).at(-1)!;
    await act(async () => remove.props.onPress());
  }
}

it.each(["strength", "cardio", "circuit"] as const)("creates a %s template from scratch, lists it, and produces an applicable workout form", async type => {
  jest.mocked(service.create).mockImplementation(async (owner, input, current) => {
    expect(current?.()).toBe(true);
    validateWorkoutTemplateContent(input.content);
    const row = {...fixture(type), userId: owner, name: input.name, description: input.description ?? null, content: input.content};
    jest.mocked(service.listForLibrary).mockResolvedValue(listing([row]));
    return row;
  });
  await openCreate(type);
  expect(button("Template name").props.value).toBe("");
  expect(button("Starting workout name").props.value).toBe("");
  await fillScratch(type);
  await appPress("Save Template");
  expect(service.create).toHaveBeenCalledTimes(1);
  expect(service.update).not.toHaveBeenCalled();
  const [owner, input] = jest.mocked(service.create).mock.calls[0];
  expect(owner).toBe("owner");
  expect(input).toMatchObject({name: "Library name", description: "Library notes",
    content: {name: "Workout name", description: "Workout notes", workoutType: type}});
  const form = templateToCreateWorkoutForm(input.content, {
    destinationWorkoutId: "destination", scheduledDatetime: "2035-01-01T12:00", availableExerciseIds: new Set(["catalog"]),
    createId: require("crypto").randomUUID,
  });
  expect(form).toMatchObject({name: "Workout name", description: "Workout notes", scheduled_datetime: "2035-01-01T12:00"});
  if (type === "strength") {
    expect(form.exercises).toMatchObject([{group_type: "superset", validUnits: ["reps", "weight"], sets: [{weight: 35}]}, {group_type: "superset", sets: []}]);
    expect(form.exercises![0].group_id).toBe(form.exercises![1].group_id);
  } else if (type === "cardio") {
    expect(form.cardio_entries).toMatchObject([{activity: "bike", distance: 3.5, intervals: [{work_duration: 55}, {work_duration: 65}]}]);
  } else {
    const [round] = form.circuit_rounds!;
    expect(round).toMatchObject({round_number: 5, rest_after_round: 90});
    expect(form.exercises).toHaveLength(2);
    expect(form.exercises!.every(exercise => exercise.circuit_id === round.id && exercise.group_id === round.id)).toBe(true);
    expect(form.exercises!.map(exercise => exercise.sets.length)).toEqual([1, 0]);
  }
  expect(button("Preview Library name")).toBeTruthy();
  expect(text()).toContain("Template created.");
  if (type !== "cardio") {
    await press("Preview Library name");
    expect(text()).toContain("No starting sets");
    const [saved] = (await service.listForLibrary("owner")).templates;
    jest.mocked(service.get).mockResolvedValueOnce(saved);
    commitEdits(saved);
    await press("Edit Template");
    await change("Template name", "Edited library name");
    await appPress("Save Changes");
    expect((await service.listForLibrary("owner")).templates[0].content.exercises[1].sets).toEqual([]);
  }
});

const draftKey = createTemplateDraftKey("owner");
const readDraft = async () => JSON.parse((await AsyncStorage.getItem(draftKey)) ?? "null");
const background = async () => { await act(async () => mockAppState.forEach(listener => listener("background"))); };
const readEditDraft = async (row: WorkoutTemplate) =>
  JSON.parse((await AsyncStorage.getItem(editTemplateDraftKey(row.userId, row.id))) ?? "null");
async function reopenEdit(row: WorkoutTemplate) {
  await act(async () => tree.unmount());
  await edit(row);
}

const saveChangesDisabled = () => appButton("Save Changes").props.disabled;

it("blocks no-op submissions on clean open, after a revert, and after reopening a saved revision", async () => {
  const row = fixture();
  await edit(row);
  expect(saveChangesDisabled()).toBe(true);
  await appPress("Save Changes");
  expect(service.update).not.toHaveBeenCalled();
  expect(getDB).not.toHaveBeenCalled();
  expect(await readEditDraft(row)).toBeNull();

  await change("Template name", "Edited name");
  expect(saveChangesDisabled()).toBe(false);
  const staleSave = appButton("Save Changes").props.onPress;
  await change("Template name", row.name);
  expect(saveChangesDisabled()).toBe(true);
  await act(async () => staleSave());
  await change("Template description", "Edited notes");
  expect(saveChangesDisabled()).toBe(false);
  await change("Template description", row.description!);
  await change("Template name", `  ${row.name}  `);
  await change("Template description", `  ${row.description}  `);
  expect(saveChangesDisabled()).toBe(true);
  await appPress("Save Changes");
  expect(service.update).not.toHaveBeenCalled();

  commitEdits(row);
  await change("Template name", "Saved name");
  await appPress("Save Changes");
  const [saved] = (await service.listForLibrary(row.userId)).templates;
  expect(saved.revision).toBe(row.revision + 1);
  jest.mocked(service.get).mockResolvedValue(saved);
  await press("Edit Template");
  expect(saveChangesDisabled()).toBe(true);
  await appPress("Save Changes");
  expect(service.update).toHaveBeenCalledTimes(1);
});

it.each([
  ["strength", "Set 1 reps", "31"],
  ["cardio", "Interval 1 work duration", "71"],
  ["circuit", "Circuit 1 Rounds", "7"],
] as const)("tracks %s content edits and reverts", async (type, label, edited) => {
  const row = fixture(type);
  await edit(row);
  expect(saveChangesDisabled()).toBe(true);
  const input = () => tree.root.findAllByType("TextInput" as any).find(node => node.props.accessibilityLabel === label)!;
  const original = input().props.value;
  await act(async () => input().props.onChangeText(edited));
  expect(saveChangesDisabled()).toBe(false);
  await act(async () => input().props.onChangeText(original));
  expect(saveChangesDisabled()).toBe(true);
  if (type === "circuit") {
    await press("Move b up within circuit");
    expect(saveChangesDisabled()).toBe(false);
    await press("Move a up within circuit");
    expect(saveChangesDisabled()).toBe(true);
  }
  await change("Starting workout name", "Edited workout name");
  expect(saveChangesDisabled()).toBe(false);
  await change("Starting workout name", row.content.name);
  expect(saveChangesDisabled()).toBe(true);
});

it("tracks grouping and zero-set exercise changes independently", async () => {
  const source = recoveryFixture("strength");
  source.exercises = source.exercises.map(exercise => ({...exercise, group_id: null, group_type: null}));
  source.exercises[1].sets = [];
  const row = {...fixture(), content: workoutToTemplateContent(source)};
  await edit(row);
  expect(saveChangesDisabled()).toBe(true);
  await press("Superset with next exercise");
  expect(saveChangesDisabled()).toBe(false);
  await act(async () => tree.root.findAllByProps({accessibilityLabel: "Ungroup exercises"})[0].props.onPress());
  expect(saveChangesDisabled()).toBe(true);
  await appPress("Select standalone exercise");
  await act(async () => tree.root.findAllByProps({accessibilityLabel: "Remove set 1"}).at(-1)!.props.onPress());
  expect(saveChangesDisabled()).toBe(false);
  await press("Delete Added movement");
  expect(saveChangesDisabled()).toBe(true);
  await press("Delete b");
  expect(saveChangesDisabled()).toBe(false);
});

it("keeps an equivalent recovered draft without enabling or performing a save", async () => {
  const row = fixture();
  await edit(row);
  await change("Template name", ` ${row.name} `);
  await change("Starting workout description", ` ${row.content.description ?? ""} `);
  await background();
  const backup = await readEditDraft(row);
  expect(backup.state).toBe("draft");
  await reopenEdit(row);
  await appPress("Restore Draft");
  expect(saveChangesDisabled()).toBe(true);
  await appPress("Save Changes");
  await back();
  expect(text()).not.toContain("Unsaved Changes");
  expect(await readEditDraft(row)).toEqual(backup);
  expect(service.update).not.toHaveBeenCalled();
});

it.each(["strength", "cardio", "circuit"] as const)("restores edited %s content after restarting and clears it on save", async type => {
  const row = fixture(type);
  await edit(row);
  await change("Template name", "Edited library name");
  await change("Template description", "Edited library notes");
  await change("Starting workout name", "Edited workout name");
  await change("Starting workout description", "Edited workout notes");
  if (type !== "cardio") {
    const remove = tree.root.findAllByProps({accessibilityLabel: "Remove set 1"}).at(-1)!;
    await act(async () => remove.props.onPress());
  }
  if (type === "cardio") {
    await change("Interval 1 work duration", "45");
    await appPress("Add interval");
    await change("Interval 2 work duration", "75");
  }
  if (type === "circuit") {
    await change("Circuit 1 Rounds", "5");
    await change("Circuit 1 Rest after round (seconds)", "90");
  }
  await background();
  const saved = await readEditDraft(row);
  expect(saved).toMatchObject({version: 1, ownerId: row.userId, state: "draft", values: {
    edit: {templateId: row.id, baseRevision: row.revision, baseRevisionId: row.revisionId},
    form: {workoutType: type},
  }});
  const {form} = saved.values;
  if (type !== "cardio") expect(form.exercises.map((exercise: WorkoutExercise) => exercise.sets.length)).toEqual([1, 0]);
  if (type === "strength") expect(form.exercises[0].validUnits).toEqual(["reps", "weight", "time", "distance"]);
  if (type === "circuit") {
    expect(form.circuit_rounds[0]).toMatchObject({round_number: 5, rest_after_round: 90});
    for (const exercise of form.exercises) {
      expect(exercise.circuit_id).toBe(form.circuit_rounds[0].id);
      expect(exercise.group_id).toBe(form.circuit_rounds[0].id);
      expect(exercise.round_number).toBe(5);
    }
  }
  if (type === "cardio") {
    const [activity] = form.cardio_entries;
    expect(activity.intervals).toMatchObject([45, 75].map(work_duration => ({work_duration, cardio_entry_id: activity.id})));
  }
  expect(service.update).not.toHaveBeenCalled();
  expect(service.create).not.toHaveBeenCalled();
  expect(getDB).not.toHaveBeenCalled();
  expect(syncService.sync).not.toHaveBeenCalled();
  expect(await readDraft()).toBeNull();
  expect(await AsyncStorage.getItem(createWorkoutDraftKey("owner"))).toBeNull();

  await reopenEdit(row);
  expect(appButton("Restore Draft")).toBeDefined();
  expect(tree.root.findAllByProps({accessibilityLabel: "Template name"})).toHaveLength(0);
  await appPress("Restore Draft");
  expect(saveChangesDisabled()).toBe(false);
  expect(button("Template name").props.value).toBe("Edited library name");
  expect(button("Template description").props.value).toBe("Edited library notes");
  expect(button("Starting workout name").props.value).toBe("Edited workout name");
  expect(button("Starting workout description").props.value).toBe("Edited workout notes");
  commitEdits(row);
  await appPress("Save Changes");
  expect(currentUpdate().slice(0, 3)).toEqual([row.userId, row.id, row.revision]);
  expect(editedContent()).toEqual(workoutToTemplateContent(form));
  expect((await readEditDraft(row)).state).toBe("cleared");
  await reopenEdit(row);
  expect(appButton("Restore Draft")).toBeUndefined();
});

it("preserves an Edit Template draft on failed save and supports discarding it on reopen", async () => {
  const row = fixture();
  await edit(row);
  await change("Template name", "Retry edit");
  jest.mocked(service.update).mockRejectedValueOnce(new Error("write failure"));
  await appPress("Save Changes");
  expect(text()).toContain("Could not save the template.");
  await reopenEdit(row);
  await back();
  expect((await readEditDraft(row)).values.name).toBe("Retry edit");
  await press("Edit Template");
  await appPress("Discard Draft");
  expect(button("Template name").props.value).toBe(row.name);
  expect((await readEditDraft(row)).state).toBe("cleared");
});

it("isolates templates within one account and keeps metadata-only saves metadata-only after restore", async () => {
  const row = fixture();
  await edit(row);
  await change("Template name", "Renamed after restart");
  await background();
  await reopenEdit(fixture("strength", "another-template"));
  expect(appButton("Restore Draft")).toBeUndefined();
  await reopenEdit(row);
  await appPress("Restore Draft");
  commitEdits(row);
  await appPress("Save Changes");
  expect(currentUpdate()[3]).toEqual({name: "Renamed after restart", description: row.description});
});

it.each(["newer on open", "newer during prompt", "deleted on open", "deleted during prompt"] as const)(
  "preserves an Edit Template draft when the source is %s", async scenario => {
    const row = fixture();
    await edit(row);
    await change("Template name", "Unfinished edit");
    await background();
    const saved = await readEditDraft(row);
    const deleted = scenario.startsWith("deleted");
    const current = deleted ? null : {...row, name: "Current template", revision: 5, revisionId: "newer"};
    if (scenario.endsWith("on open")) {
      await act(async () => tree.unmount());
      jest.mocked(service.get).mockResolvedValue(current);
      await render();
      await press(`Preview ${row.name}`);
      await press("Edit Template");
    } else {
      await reopenEdit(row);
      jest.mocked(service.get).mockResolvedValue(current);
      await appPress("Restore Draft");
    }
    expect(text()).toContain(deleted ? "This template is no longer available" : "This template changed since the draft was created.");
    expect(appButton("Restore Draft")).toBeUndefined();
    expect(appButton("Save Changes")).toBeUndefined();
    expect(await readEditDraft(row)).toEqual(saved);
    if (!deleted) {
      await appPress("Discard Draft and Open Current Template");
      expect(button("Template name").props.value).toBe("Current template");
      expect((await readEditDraft(row)).state).toBe("cleared");
    }
    expect(service.update).not.toHaveBeenCalled();
    expect(service.create).not.toHaveBeenCalled();
  },
);

it.each(["owner", "template", "version", "malformed"] as const)("rejects %s Edit Template draft data", async failure => {
  const row = fixture("circuit");
  await edit(row);
  await change("Template name", "Untrusted draft");
  await background();
  const saved = await readEditDraft(row);
  if (failure === "owner") saved.ownerId = "other";
  if (failure === "template") saved.values.edit.templateId = "different";
  if (failure === "version") saved.version = 2;
  if (failure === "malformed") saved.values.form.exercises[0].circuit_id = "missing round";
  await AsyncStorage.setItem(editTemplateDraftKey(row.userId, row.id), JSON.stringify(saved));
  await reopenEdit(row);
  expect(text()).toContain("invalid or uses an unsupported version");
  expect(text()).not.toContain("Untrusted draft");
  expect(appButton("Restore Draft")).toBeUndefined();
});

it("ignores pending restore after an account switch and keeps the owner's backup", async () => {
  const row = fixture();
  await edit(row);
  await change("Template name", "Private edit");
  await background();
  await reopenEdit(row);
  const lookup = deferred();
  jest.mocked(service.get).mockReturnValueOnce(lookup.promise);
  await act(async () => { void appButton("Restore Draft").props.onPress(); });
  const other = {...row, userId: "other", name: "Other template"};
  jest.mocked(service.get).mockResolvedValue(other);
  jest.mocked(service.listForLibrary).mockResolvedValue(listing([other]));
  mockUser = {id: other.userId}; mockSession++;
  await rerender();
  await act(async () => lookup.resolve(row));
  await press("Preview Other template");
  await press("Edit Template");
  expect(appButton("Restore Draft")).toBeUndefined();
  expect(button("Template name").props.value).toBe(other.name);
  expect((await readEditDraft(row)).values.name).toBe("Private edit");
  expect(await readEditDraft(other)).toBeNull();
});

it.each(["save", "discard"] as const)("serializes an in-flight edit backup ahead of %s cleanup", async action => {
  const row = fixture();
  await edit(row);
  const storage = jest.mocked(AsyncStorage.setItem);
  const write = storage.getMockImplementation()!;
  const pending = deferred();
  storage.mockImplementationOnce(async (key, value) => { await pending.promise; await write(key, value); });
  await change("Template name", "Writing");
  await background();
  await change("Template name", "Pending debounce");
  commitEdits(row);
  if (action === "discard") {
    await back();
    await appPress("Continue Editing");
    expect(button("Template name").props.value).toBe("Pending debounce");
    await back();
  }
  await act(async () => { void appButton(action === "save" ? "Save Changes" : "Discard Changes").props.onPress(); });
  await act(async () => pending.resolve(undefined));
  await background();
  expect((await readEditDraft(row)).state).toBe("cleared");
  await reopenEdit(row);
  expect(appButton("Restore Draft")).toBeUndefined();
});

async function reopenCreate() {
  await act(async () => tree.unmount());
  await openCreate();
}

it.each(["strength", "cardio", "circuit"] as const)("restores the complete %s scratch template after remount and clears its draft on save", async type => {
  await openCreate(type);
  await fillScratch(type);
  await background();
  const draft = await readDraft();
  expect(draft).toMatchObject({version: 1, ownerId: "owner", state: "draft", values: {
    name: " Library name ", description: "Library notes",
    form: {name: "Workout name", description: "Workout notes", workoutType: type},
  }});
  expect(draft.values.form).not.toHaveProperty("scheduled_datetime");
  expect(getDB).not.toHaveBeenCalled();
  expect(service.create).not.toHaveBeenCalled();
  expect(service.update).not.toHaveBeenCalled();
  expect(syncService.sync).not.toHaveBeenCalled();
  expect(await AsyncStorage.getItem(createWorkoutDraftKey("owner"))).toBeNull();

  await reopenCreate();
  expect(text()).toContain("Recover unfinished template?");
  expect(tree.root.findAllByProps({accessibilityLabel: "Template name"})).toHaveLength(0);
  expect(service.get).toHaveBeenCalledWith("owner", draft.values.form.id, {includeDeleted: true});
  await appPress("Restore Draft");
  expect(button("Template name").props.value).toBe(" Library name ");
  expect(button("Template description").props.value).toBe("Library notes");
  expect(button("Starting workout name").props.value).toBe("Workout name");
  expect(button("Starting workout description").props.value).toBe("Workout notes");
  expect(button("Workout type").props.selectedValue).toBe(type);
  jest.mocked(service.create).mockResolvedValueOnce(fixture(type, draft.values.form.id));
  await appPress("Save Template");
  const [, submitted] = jest.mocked(service.create).mock.calls[0];
  expect(submitted.id).toBe(draft.values.form.id);
  expect(submitted.content).toEqual(workoutToTemplateContent(draft.values.form));
  if (type !== "cardio") expect(draft.values.form.exercises.map((exercise: WorkoutExercise) => exercise.sets.length)).toEqual([1, 0]);
  if (type === "circuit") expect(draft.values.form.circuit_rounds[0]).toMatchObject({round_number: 5, rest_after_round: 90});
  if (type === "cardio") expect(draft.values.form.cardio_entries[0].intervals).toHaveLength(2);
  expect((await readDraft()).state).toBe("cleared");
  await reopenCreate();
  expect(appButton("Restore Draft")).toBeUndefined();
});

it("debounces metadata edits and discards a pending backup through Android Back", async () => {
  jest.useFakeTimers();
  try {
    await openCreate();
    expect(await readDraft()).toBeNull();
    await change("Template name", "First");
    await act(async () => jest.advanceTimersByTime(200));
    await change("Template name", "Latest");
    await act(async () => jest.advanceTimersByTime(349));
    expect(await readDraft()).toBeNull();
    await act(async () => jest.advanceTimersByTime(1));
    expect((await readDraft()).values.name).toBe("Latest");
    await change("Template description", "Pending");
    await back();
    await appPress("Continue Editing");
    expect(button("Template description").props.value).toBe("Pending");
    await back();
    await appPress("Discard Changes");
    await act(async () => jest.advanceTimersByTime(1000));
    expect((await readDraft()).state).toBe("cleared");
    await reopenCreate();
    expect(appButton("Restore Draft")).toBeUndefined();
  } finally {
    jest.useRealTimers();
  }
});

it("preserves a failed save for recovery and allows discarding it without restoration", async () => {
  await openCreate("strength");
  await change("Template name", "Retry later");
  await appPress("Select standalone exercise");
  jest.mocked(service.create).mockRejectedValueOnce(new Error("write failed"));
  await appPress("Save Template");
  expect(text()).toContain("Could not save the template.");
  await reopenCreate();
  expect(text()).toContain("Retry later");
  // Closing the prompt leaves the storage untouched.
  await back();
  await press("Create Template");
  expect(appButton("Restore Draft")).toBeDefined();
  await appPress("Discard Draft");
  expect(button("Template name").props.value).toBe("");
  await appPress("Cancel");
  expect(appButton("Discard Changes")).toBeUndefined();
  await reopenCreate();
  expect(appButton("Restore Draft")).toBeUndefined();
});

it("suppresses a leftover draft if its template already committed", async () => {
  await openCreate();
  await change("Template name", "Already committed");
  await background();
  const id = (await readDraft()).values.form.id;
  jest.mocked(service.get).mockResolvedValueOnce(fixture("strength", id));
  await reopenCreate();
  expect(service.get).toHaveBeenCalledWith("owner", id, {includeDeleted: true});
  expect(appButton("Restore Draft")).toBeUndefined();
  expect((await readDraft()).state).toBe("cleared");
  expect(service.create).not.toHaveBeenCalled();
});

it("ignores an old account's draft when its lookup completes after switching", async () => {
  await openCreate();
  await change("Template name", "Private draft");
  await background();
  const lookup = deferred();
  jest.mocked(service.get).mockReturnValueOnce(lookup.promise);
  await reopenCreate();
  expect(text()).toContain("Checking for an unfinished template");
  mockUser = {id: "other"}; mockSession++;
  await rerender();
  await press("Create Template");
  await act(async () => lookup.resolve(null));
  expect(text()).not.toContain("Private draft");
  expect(appButton("Restore Draft")).toBeUndefined();
  expect(button("Template name").props.value).toBe("");
  expect((await readDraft()).values.name).toBe("Private draft");
});

it("keeps a pending creation and its cleanup scoped to the original account", async () => {
  await openCreate("strength");
  await change("Template name", "Old account");
  await appPress("Select standalone exercise");
  const pending = deferred();
  jest.mocked(service.create).mockReturnValueOnce(pending.promise);
  await act(async () => { void appButton("Save Template").props.onPress(); });
  const oldGuard = jest.mocked(service.create).mock.calls[0][2]!;
  expect(oldGuard()).toBe(true);
  const row = fixture();
  mockUser = {id: "other"}; mockSession++;
  await rerender();
  await press("Create Template");
  await change("Template name", "New account");
  expect(oldGuard()).toBe(false);
  await act(async () => pending.resolve(row));
  await background();
  expect((await readDraft()).values.name).toBe("Old account");
  expect(JSON.parse((await AsyncStorage.getItem(createTemplateDraftKey("other")))!).values.name).toBe("New account");
  expect(text()).not.toContain("Template created.");
});

it.each(["version", "owner", "malformed"] as const)("rejects a draft with invalid %s without opening it", async failure => {
  const {user_id, scheduled_datetime, is_completed, completed_at, perceived_effort, ...form} = recoveryFixture("circuit");
  if (failure === "malformed") form.exercises[0].circuit_id = "wrong-round";
  await AsyncStorage.setItem(draftKey, JSON.stringify({version: failure === "version" ? 2 : 1, state: "draft",
    ownerId: failure === "owner" ? "other" : "owner", values: {name: "Invalid draft", description: "", form}}));
  await openCreate();
  expect(text()).toContain("invalid or uses an unsupported version");
  expect(text()).not.toContain("Invalid draft");
  expect(service.get).not.toHaveBeenCalled();
  await appPress("Discard Draft");
  expect((await readDraft()).state).toBe("cleared");
});

it("leaves persisted create backups untouched while editing an existing template", async () => {
  const existing = fixture();
  await openCreate();
  await change("Template name", "Separate draft");
  await background();
  const saved = await readDraft();
  await act(async () => tree.unmount());
  commitEdits(existing);
  await edit(existing);
  await change("Template name", "Edited template");
  await background();
  await appPress("Save Changes");
  expect(await readDraft()).toEqual(saved);
  expect(service.get).toHaveBeenCalledTimes(1);
  expect(service.get).toHaveBeenCalledWith(existing.userId, existing.id);
});

it("protects scratch metadata on Cancel and Android Back, and validates required fields before saving", async () => {
  await openCreate();
  await appPress("Save Template");
  expect(text()).toContain("Enter a template name.");
  await change("Template name", "Draft");
  await appPress("Save Template");
  expect(text()).toContain("Select a workout type.");
  await choose("Workout type", "strength");
  await appPress("Save Template");
  expect(text()).toContain("Add at least one exercise.");
  await appPress("Cancel");
  await appPress("Continue Editing");
  expect(button("Template name").props.value).toBe("Draft");
  await back();
  expect(text()).toContain("Unsaved Changes");
  await appPress("Discard Changes");
  expect(tree.root.findAllByProps({accessibilityLabel: "Template name"})).toHaveLength(0);
  expect(service.create).not.toHaveBeenCalled();
});

it("preserves a scratch draft for retry after a failed save and ignores duplicate submissions", async () => {
  await openCreate("strength");
  await change("Template name", "Draft");
  await appPress("Select standalone exercise");
  const pending = deferred();
  jest.mocked(service.create).mockReturnValueOnce(pending.promise);
  const save = appButton("Save Template").props.onPress;
  await act(async () => { void save(); void save(); });
  expect(service.create).toHaveBeenCalledTimes(1);
  await act(async () => { pending.reject(new Error("disk failure")); });
  expect(text()).toContain("Could not save the template. Try again.");
  expect(button("Template name").props.value).toBe("Draft");
  jest.mocked(service.create).mockResolvedValueOnce(fixture());
  await appPress("Save Template");
  expect(service.create).toHaveBeenCalledTimes(2);
  expect(jest.mocked(service.create).mock.calls[1][1].content).toMatchObject({name: "Draft"});
});

it("blocks a scratch save after the authenticated account changes during validation", async () => {
  await openCreate("strength");
  await change("Template name", "Private draft");
  await appPress("Select standalone exercise");
  const catalog = await exerciseService.getExercises();
  const pending = deferred();
  jest.mocked(exerciseService.getExercises).mockReturnValueOnce(pending.promise);
  await act(async () => { void appButton("Save Template").props.onPress(); });
  mockUser = {id: "other"};
  mockSession++;
  await act(async () => { pending.resolve(catalog); });
  expect(service.create).not.toHaveBeenCalled();
  await rerender();
  expect(text()).not.toContain("Private draft");
  expect(service.listForLibrary).toHaveBeenLastCalledWith("other");
});

it("edits Strength metadata, units, groups, exercise order and sets, then refreshes the preview", async () => {
  const row = fixture();
  commitEdits(row);
  await edit(row);
  expect(button("Template name").props.value).toBe(row.name);
  expect(button("Template description").props.value).toBe("Library notes");
  await change("Template name", " Updated strength ");
  await change("Template description", "Updated library notes");
  await press("Delete b");
  await appPress("Select standalone exercise");
  expect(tree.root.findAllByProps({accessibilityRole: "radio"}).filter(node =>
    String(node.props.accessibilityLabel).startsWith("Added movement:")).map(node => node.props.accessibilityLabel))
    .toEqual(["Added movement: reps + weight + time + distance", "Added movement: reps", "Added movement: reps + weight"]);
  await press("Move Added movement up");
  await press("Superset with next exercise");
  await act(async () => tree.root.findAllByProps({accessibilityLabel: "Change to compound set"})[0].props.onPress());
  await press("Add set to Added movement");
  await act(async () => tree.root.findAllByProps({accessibilityLabel: "Set 2 reps"})[0].props.onChangeText("22"));
  await press("Add set to Added movement");
  expect(tree.root.findAll(node => /^Move set \d+ (up|down)$/.test(node.props.accessibilityLabel ?? ""))).toHaveLength(0);
  await press("Remove set 2");
  await press("Added movement: reps + weight");
  await act(async () => tree.root.findAllByProps({accessibilityLabel: "Set 1 weight"})[0].props.onChangeText("47.5"));
  expect(service.update).not.toHaveBeenCalled();
  await appPress("Save Changes");
  expect(service.update).toHaveBeenCalledWith("owner", row.id, 4, expect.objectContaining({
    name: "Updated strength", description: "Updated library notes",
  }), expect.any(Function));
  const content = editedContent();
  expect(content.name).toBe(row.content.name);
  expect(content.description).toBe(row.content.description);
  expect(content.exercises).toMatchObject([
    {exercise_name: "Added movement", exercise_id: "catalog", exercise_order: 0, group_type: "compound_set",
      validUnits: ["reps", "weight"], sets: [{reps: 12, weight: 47.5, set_order: 1}, {reps: 0, set_order: 2}]},
    {exercise_name: "a", exercise_order: 1, group_type: "compound_set"},
  ]);
  expect(content.exercises[1].group_key).toBe(content.exercises[0].group_key);
  expect(button("Preview Updated strength")).toBeTruthy();
  expect(text()).toContain("Updated library notes");
  expect(text()).toContain("Weight: 47.5");
  expect(text()).toContain("Template updated.");
});

it("edits cardio activity, measurements, and interval structure using the cardio builder", async () => {
  const original = fixture("cardio");
  const row = {...original, content: {...original.content, exercises: []}};
  commitEdits(row);
  await edit(row);
  const picker = () => tree.root.findAllByType("Picker" as any).find(node => node.props.accessibilityLabel === "Cardio activity")!;
  await act(async () => picker().props.onValueChange("bike"));
  await change("Cardio duration", "25");
  await change("Cardio distance", "3.5");
  await change("Interval 1 work duration", "55");
  await appPress("Add interval");
  await change("Interval 2 work duration", "60");
  await change("Interval 2 notes", "Last interval");
  await appPress("Remove interval 1");
  await change("Interval 1 rest duration", "20");
  await appPress("Save Changes");
  expect(editedContent().cardio_entries).toMatchObject([{activity: "bike", duration: 25, distance: 3.5,
    intervals: [{interval_order: 1, work_duration: 60, rest_duration: 20, notes: "Last interval"}]}]);
  expect(exerciseService.getExercises).not.toHaveBeenCalled();
  expect(text()).toContain("Work: 60 s");
});

it("edits circuit settings, members and sets while retaining contiguous circuit links", async () => {
  const source = recoveryFixture("circuit");
  const secondCircuitId = "second-round";
  source.circuit_rounds.push({...source.circuit_rounds[0], id: secondCircuitId});
  source.exercises.push({...mockNewExercise(source.id), id: "last-movement", exercise_name: "Last movement",
    exercise_order: 2, group_type: "circuit", group_id: secondCircuitId, circuit_id: secondCircuitId, round_number: 3,
    sets: []});
  const row = {...fixture("circuit"), content: workoutToTemplateContent(source)};
  commitEdits(row);
  await edit(row);
  await change("Circuit 1 Rounds", "5");
  await change("Circuit 1 Rest after round (seconds)", "90");
  await press("Move b up within circuit");
  const addExercises = tree.root.findAllByType("Pressable" as any).find(node => node.props.accessibilityLabel === "Add exercises to Circuit 1")!;
  const circuitGroup = tree.root.findAllByType("View" as any).find(node => node.props.testID?.startsWith("circuit-group-"))!;
  expect(circuitGroup.findAllByType("Pressable" as any)).toContain(addExercises);
  expect(addExercises.findByType("Text" as any).props.children).toBe("Add Exercise");
  await act(async () => addExercises.props.onPress());
  await appPress("Select circuit exercise");
  await act(async () => tree.root.findAllByType("Pressable" as any).find(node =>
    node.findAllByType("Text" as any).some(label => label.props.children === "Add to circuit"))!.props.onPress());
  await press("Added movement: reps + weight");
  await press("Add set to Added movement");
  await press("Delete a");
  await press("Move Circuit 1 down");
  await appPress("Save Changes");
  const content = editedContent();
  const first = content.circuit_rounds[0], second = content.circuit_rounds[1];
  expect(first.round_number).toBe(3);
  expect(second).toMatchObject({round_number: 5, rest_after_round: 90});
  expect(content.exercises).toMatchObject([
    {exercise_name: "Last movement", circuit_key: first.key, group_key: first.key, round_number: 3},
    {exercise_name: "b", circuit_key: second.key, group_key: second.key, round_number: 5},
    {exercise_name: "Added movement", circuit_key: second.key, group_key: second.key, round_number: 5,
      validUnits: ["reps", "weight"],
      sets: [{reps: 12}, {reps: 0}]},
  ]);
});

it("keeps edits local when catalog metadata becomes malformed during template editing", async () => {
  const row = fixture();
  await edit(row);
  const reps = tree.root.findAllByType("TextInput" as any).find(node => node.props.accessibilityLabel === "Set 1 reps")!;
  await act(async () => reps.props.onChangeText("17"));
  const [catalogExercise] = await exerciseService.getExercises();
  jest.mocked(exerciseService.getExercises).mockResolvedValueOnce([{...catalogExercise, unitCombinations: []}]);
  await appPress("Save Changes");
  expect(text()).toContain("Tracking options are unavailable");
  expect(reps.props.value).toBe("17");
  expect(service.update).not.toHaveBeenCalled();
});

it("cancels cleanly and requires a discard confirmation for Android Back or Cancel with changes", async () => {
  const row = fixture();
  await edit(row);
  await appPress("Cancel");
  expect(button("Edit Template")).toBeTruthy();
  await press("Edit Template");
  await change("Template description", "Local edits");
  await back();
  expect(text()).toContain("Unsaved Changes");
  await appPress("Continue Editing");
  expect(button("Template description").props.value).toBe("Local edits");
  await appPress("Cancel");
  await appPress("Discard Changes");
  expect(text()).toContain("Library notes");
  expect(text()).not.toContain("Local edits");
  expect(service.update).not.toHaveBeenCalled();
});

it("keeps editor values and rejects a stale revision until the user chooses to discard", async () => {
  const row = fixture();
  jest.mocked(service.update).mockRejectedValueOnce(new WorkoutTemplateConflictError(4, 5));
  await edit(row);
  await change("Template name", "Pending edit");
  await appPress("Save Changes");
  expect(text()).toContain("This template changed while you were editing.");
  expect(button("Template name").props.value).toBe("Pending edit");
  expect(appButton("Save Changes").props.disabled).toBe(true);
  await appPress("Save Changes");
  expect(service.update).toHaveBeenCalledTimes(1);
  const newer = {...row, name: "Latest name", revision: 5};
  jest.mocked(service.listForLibrary).mockResolvedValue(listing([newer]));
  await appPress("Cancel");
  await appPress("Discard Changes");
  expect(button("Preview Latest name")).toBeTruthy();
});

it("protects content-only edits on Back and rejects malformed content before persistence", async () => {
  const row = fixture();
  await edit(row);
  const reps = () => tree.root.findAllByType("TextInput" as any).find(node => node.props.accessibilityLabel === "Set 1 reps")!;
  await act(async () => reps().props.onChangeText("-2"));
  expect(reps().props.value).toBe("8");
  // Time still allows malformed input through to template-level validation.
  const setInput = () => tree.root.findAllByType("TextInput" as any).find(node => node.props.accessibilityLabel === "Set 1 time")!;
  await act(async () => setInput().props.onChangeText("-2"));
  await back();
  expect(text()).toContain("Unsaved Changes");
  await back();
  expect(setInput().props.value).toBe("-2");
  await appPress("Save Changes");
  expect(text()).toContain("Review the template before saving.");
  expect(setInput().props.value).toBe("-2");
  expect(service.update).not.toHaveBeenCalled();
});

it("validates the name, blocks duplicate Save presses, and retries a persistence failure", async () => {
  const row = fixture();
  commitEdits(row);
  const pending = deferred();
  jest.mocked(service.update).mockReturnValueOnce(pending.promise);
  await edit(row);
  await change("Template name", "   ");
  await appPress("Save Changes");
  expect(text()).toContain("Enter a template name.");
  expect(service.update).not.toHaveBeenCalled();
  await change("Template name", "Retry template");
  await act(async () => {
    const save = appButton("Save Changes").props.onPress;
    void save();
    void save();
  });
  await back();
  expect(service.update).toHaveBeenCalledTimes(1);
  await act(async () => pending.reject(new Error("Outbox write failed")));
  expect(text()).toContain("Could not save the template. Try again.");
  expect(button("Template name").props.value).toBe("Retry template");
  await appPress("Save Changes");
  expect(service.update).toHaveBeenCalledTimes(2);
  expect(currentUpdate()[3]).toEqual({name: "Retry template", description: row.description});
  expect(button("Preview Retry template")).toBeTruthy();
});

it("rejects missing catalog references when opening or saving and keeps the current editor values", async () => {
  const row = fixture();
  const catalog = jest.mocked(exerciseService.getExercises);
  catalog.mockResolvedValueOnce([]);
  await edit(row);
  expect(text()).toContain("unavailable in your local catalog");
  await appPress("Retry");
  await change("Template name", "Retained name");
  catalog.mockResolvedValueOnce([]);
  await appPress("Save Changes");
  expect(text()).toContain("unavailable in your local catalog");
  expect(button("Template name").props.value).toBe("Retained name");
  expect(service.update).not.toHaveBeenCalled();
});

it("abandons a pending save validation across an account switch before React renders it", async () => {
  const row = fixture();
  await edit(row);
  await change("Template name", "Owner-only changes");
  const catalog = deferred();
  jest.mocked(exerciseService.getExercises).mockReturnValueOnce(catalog.promise);
  await appPress("Save Changes");
  mockUser = {id: "another-owner"}; mockSession++;
  jest.mocked(service.listForLibrary).mockResolvedValue(listing([]));
  await act(async () => catalog.resolve([{id: "catalog"}]));
  expect(service.update).not.toHaveBeenCalled();
  await rerender();
  expect(text()).not.toContain("Owner-only changes");
  expect(service.listForLibrary).toHaveBeenLastCalledWith("another-owner");
});

it("shows loading then the empty state for the authenticated owner", async () => {
  const pending = deferred(); jest.mocked(service.listForLibrary).mockReturnValue(pending.promise);
  await render(); expect(tree.root.findByProps({accessibilityLabel: "Loading templates"})).toBeTruthy();
  expect(service.listForLibrary).toHaveBeenCalledWith("owner"); expect(text()).not.toContain("No templates yet");
  await act(async () => pending.resolve(listing([]))); expect(text()).toContain("No templates yet");
});

it.each(["strength", "cardio", "circuit"] as const)("renders and previews complete %s content read-only", async type => {
  const row = fixture(type); jest.mocked(service.listForLibrary).mockResolvedValue(listing([row])); await render();
  expect(text()).toContain(`${type} library`); expect(text()).toContain("2 exercises · 2 sets · 1 cardio entries");
  await press(`Preview ${row.name}`);
  expect(text()).toContain("Reps: 8 · Weight: 42.5 · Time: 30 · Distance: 1.5 · Warm-up");
  expect(text()).toContain("Interval 1 · Work: 30 s · Rest: 15 s · Distance: 0.2 km · Calories: 10");
  expect(text()).toContain("Heart rate zone: z4"); expect(text()).toContain("Finisher");
  if (type === "circuit") expect(text()).toContain("3 rounds · Rest after round: 60");
  else expect(text()).toContain("Superset 1");
  expect(tree.root.findAllByType("TextInput" as any)).toHaveLength(0);
  await act(async () => tree.root.findByType("Modal" as any).props.onRequestClose());
  expect(tree.root.findAllByType("Modal" as any)).toHaveLength(0);
});

it("duplicates using the rendered revision and refreshes immediately after commit", async () => {
  const row = fixture(), copy = {...fixture(), id: "copy", name: "strength library (copy)"};
  jest.mocked(service.listForLibrary).mockResolvedValueOnce(listing([row])).mockResolvedValueOnce(listing([row, copy]));
  await render(); await press("Duplicate strength library");
  expect(service.duplicate).toHaveBeenCalledWith("owner", row.id, 4);
  expect(service.listForLibrary).toHaveBeenCalledTimes(2); expect(text()).toContain(copy.name); expect(text()).toContain("Template duplicated.");
});

it("requires confirmation, supports Android Back/cancel, and deletes with the captured revision", async () => {
  const row = fixture(); jest.mocked(service.listForLibrary).mockResolvedValueOnce(listing([row])).mockResolvedValueOnce(listing([])); await render();
  await press("Delete strength library"); expect(service.delete).not.toHaveBeenCalled();
  await act(async () => tree.root.findByType("Modal" as any).props.onRequestClose());
  expect(service.delete).not.toHaveBeenCalled();
  await press("Delete strength library"); await press("Cancel"); expect(service.delete).not.toHaveBeenCalled();
  await press("Delete strength library"); await press("Confirm delete template");
  expect(service.delete).toHaveBeenCalledWith("owner", row.id, 4); expect(text()).toContain("No templates yet");
});

it.each(["duplicate", "delete"] as const)("reports %s revision conflicts and refreshes without retrying the mutation", async kind => {
  const row = fixture(); jest.mocked(service.listForLibrary).mockResolvedValueOnce(listing([row])).mockResolvedValueOnce(listing([{...row, name: "Newer name", revision: 5}]));
  jest.mocked(service[kind]).mockRejectedValueOnce(new WorkoutTemplateConflictError(4, 5)); await render();
  if (kind === "duplicate") await press("Duplicate strength library");
  else { await press("Delete strength library"); await press("Confirm delete template"); }
  expect(service[kind]).toHaveBeenCalledTimes(1); expect(text()).toContain("Review it before trying again"); expect(text()).toContain("Newer name");
});

it("shows list-level failures and recovers on refresh", async () => {
  jest.mocked(service.listForLibrary).mockRejectedValueOnce(new Error("Disk failure")); await render();
  expect(text()).toContain("Could not load");
  expect(text()).not.toContain("No templates yet");
  await press("Refresh templates"); expect(text()).toContain("No templates yet");
});

it("warns alongside usable templates and clears the warning after recovery", async () => {
  const row = fixture();
  const copy = {...row, id: "copy", name: "New copy"};
  jest.mocked(service.listForLibrary)
    .mockResolvedValueOnce(listing([row], true))
    .mockResolvedValueOnce(listing([row, copy], true))
    .mockResolvedValueOnce(listing([copy], true))
    .mockResolvedValueOnce(listing([copy]));
  await render();
  expect(text()).toContain("Some saved templates could not be loaded");
  await press("Preview strength library");
  expect(text()).toContain("Library notes");
  await press("Close preview");
  await press("Duplicate strength library");
  expect(service.duplicate).toHaveBeenCalledWith("owner", row.id, row.revision);
  await press("Delete strength library");
  await press("Confirm delete template");
  expect(service.delete).toHaveBeenCalledWith("owner", row.id, row.revision);
  expect(text()).toContain(copy.name);
  expect(text()).toContain("Some saved templates could not be loaded");
  await press("Refresh templates");
  expect(text()).toContain(copy.name);
  expect(text()).not.toContain("Some saved templates");
});

it("shows the warning instead of the empty library message when every template is unavailable", async () => {
  jest.mocked(service.listForLibrary).mockResolvedValue(listing([], true));
  await render();
  expect(text()).toContain("Some saved templates could not be loaded");
  expect(text()).not.toContain("No templates yet");
});

it("reports a failed mutation without claiming success or retrying it", async () => {
  jest.mocked(service.listForLibrary).mockResolvedValue(listing([fixture()])); jest.mocked(service.duplicate).mockRejectedValueOnce(new Error("Disk full"));
  await render(); await press("Duplicate strength library");
  expect(text()).toContain("could not be confirmed"); expect(text()).not.toContain("Template duplicated."); expect(service.duplicate).toHaveBeenCalledTimes(1);
});

it("keeps confirmed commit notice separate from refresh failure", async () => {
  jest.mocked(service.listForLibrary).mockResolvedValueOnce(listing([fixture()])).mockRejectedValueOnce(new Error("Read failure"));
  await render(); await press("Duplicate strength library");
  expect(text()).toContain("Template duplicated."); expect(text()).toContain("Could not load"); expect(service.duplicate).toHaveBeenCalledTimes(1);
});

it("blocks double taps and cancellation while deleting", async () => {
  const pending = deferred(); jest.mocked(service.listForLibrary).mockResolvedValue(listing([fixture()])); jest.mocked(service.delete).mockReturnValueOnce(pending.promise);
  await render(); await press("Delete strength library"); await press("Confirm delete template"); await press("Confirm delete template"); await press("Cancel");
  await act(async () => tree.root.findByType("Modal" as any).props.onRequestClose());
  expect(service.delete).toHaveBeenCalledTimes(1); expect(tree.root.findAllByType("Modal" as any)).toHaveLength(1);
  await act(async () => pending.resolve(fixture()));
});

it("clears previews synchronously on account switch and ignores old reads", async () => {
  const pending = deferred(); jest.mocked(service.listForLibrary).mockReturnValueOnce(pending.promise).mockResolvedValueOnce(listing([]));
  await render(); mockUser = {id: "other"}; await rerender();
  await act(async () => pending.resolve(listing([{...fixture(), userId: "owner", name: "Private old row"}], true)));
  expect(text()).not.toContain("Private old row"); expect(text()).not.toContain("Some saved templates"); expect(service.listForLibrary).toHaveBeenLastCalledWith("other");
});

it("removes account rows and an open preview on session replacement, including same-account login", async () => {
  jest.mocked(service.listForLibrary).mockResolvedValueOnce(listing([fixture()])).mockResolvedValueOnce(listing([])); await render(); await press("Preview strength library");
  mockSession++; await rerender();
  expect(text()).not.toContain("strength library"); expect(tree.root.findAllByType("Modal" as any)).toHaveLength(0);
});

it.each([true, false])("ignores stale mutation completion after account switch (success=%s)", async success => {
  const pending = deferred(); jest.mocked(service.listForLibrary).mockResolvedValueOnce(listing([fixture()])).mockResolvedValueOnce(listing([])); jest.mocked(service.duplicate).mockReturnValueOnce(pending.promise);
  await render(); await press("Duplicate strength library"); mockUser = {id: "other"}; await rerender();
  await act(async () => { if (success) pending.resolve(fixture()); else pending.reject(new Error("Old owner failure")); });
  expect(text()).not.toContain("Template duplicated"); expect(text()).not.toContain("could not be confirmed"); expect(service.listForLibrary).toHaveBeenCalledTimes(2);
});

it("ignores a callback captured before sign-out", async () => {
  jest.mocked(service.listForLibrary).mockResolvedValue(listing([fixture()])); await render(); const callback = button("Duplicate strength library").props.onPress;
  mockUser = null; await rerender(); await act(async () => callback());
  expect(service.duplicate).not.toHaveBeenCalled(); expect(tree.toJSON()).toBeNull();
});

it("lets the newest overlapping refresh win even when the older read finishes last", async () => {
  const older = deferred(), newer = deferred();
  jest.mocked(service.listForLibrary).mockResolvedValueOnce(listing([fixture()])).mockReturnValueOnce(older.promise).mockReturnValueOnce(newer.promise);
  await render(); const refresh = button("Refresh templates").props.onPress;
  await act(async () => { refresh(); refresh(); });
  await act(async () => newer.resolve(listing([{...fixture(), name: "Newest row"}])));
  await act(async () => older.resolve(listing([{...fixture(), name: "Stale row"}], true)));
  expect(text()).toContain("Newest row"); expect(text()).not.toContain("Stale row"); expect(text()).not.toContain("Some saved templates");
});

it("previews compound groups and missing catalog snapshots without applying a workout", async () => {
  const row = fixture(); row.content = {...row.content, exercises: row.content.exercises.map(exercise => ({...exercise, exercise_id: null, group_type: "compound_set" as const}))};
  jest.mocked(service.listForLibrary).mockResolvedValue(listing([row])); await render(); await press("Preview strength library");
  expect(text()).toContain("Compound set 1"); expect(text()).toContain("Exercise catalog reference unavailable");
  expect(service.duplicate).not.toHaveBeenCalled(); expect(service.delete).not.toHaveBeenCalled();
});

it.each(["light", "dark"])("uses %s theme colors and accessible touch targets", async mode => {
  mockMode = mode; jest.mocked(service.listForLibrary).mockResolvedValue(listing([fixture()])); await render(); await press("Delete strength library");
  const action = button("Confirm delete template"), {tokens} = require("@/utils/colorTheme");
  expect(action.findByType("Text" as any).props.style[1].color).toBe(tokens[mode].textDanger);
  expect(action.props.style({pressed: false}).minHeight).toBe(tokens.spacing.buttonHeight);
  expect(tree.root.findByProps({accessibilityViewIsModal: true})).toBeTruthy();
});

it("reloads SQLite on a matching committed template change without triggering sync", async () => {
  const first = fixture();
  const pulled = {...first, name: "Downloaded library row"};
  jest.mocked(service.listForLibrary).mockResolvedValueOnce(listing([first]));
  await act(async () => { tree = TestRenderer.create(<TemplateLibrary />); });
  expect(service.listForLibrary).toHaveBeenCalledTimes(1);

  await act(async () => { notifyTemplateLibraryChanged("another-owner"); });
  expect(service.listForLibrary).toHaveBeenCalledTimes(1);

  jest.mocked(service.listForLibrary).mockResolvedValueOnce(listing([pulled]));
  await act(async () => { notifyTemplateLibraryChanged(mockUser.id); });
  expect(service.listForLibrary).toHaveBeenCalledTimes(2);
  expect(tree.root.findAllByProps({accessibilityLabel: "Preview Downloaded library row"})).not.toHaveLength(0);
  expect(syncService.sync).not.toHaveBeenCalled();

  await act(async () => { tree.unmount(); });
  await act(async () => { notifyTemplateLibraryChanged(mockUser.id); });
  expect(service.listForLibrary).toHaveBeenCalledTimes(2);
});
