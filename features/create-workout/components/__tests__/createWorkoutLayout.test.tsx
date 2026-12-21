import { headerSave, mockHeaderNavigation } from "@/test-utils/workoutHeader";
import React from "react";
import AsyncStorage from "@react-native-async-storage/async-storage";
import TestRenderer, { act } from "react-test-renderer";
import { Platform } from "react-native";
import { UseFormReturn } from "react-hook-form";
import CreateWorkout from "@/app/(app)/CreateWorkout";
import { CreateWorkoutForm } from "@/types/interfaces/types";
import { AppButton } from "@/components/button";
import { exerciseService } from "@/services/exerciseService";
import { workoutTemplateService, WorkoutTemplateStoredDataError } from "@/services/workoutTemplateService";
import { workoutService } from "@/services/workoutService";
import { recoveryFixture } from "@/test-utils/workoutRecoveryFixture";
import type { WorkoutTemplate } from "@/types/interfaces/workoutTemplatePersistence";
import { workoutToTemplateContent } from "@/utils/workoutTemplates";
import { createWorkoutDraftKey } from "@/services/createWorkoutDraft";

let mockForm: UseFormReturn<CreateWorkoutForm>;
const mockPush = jest.fn();
const mockInsertWorkout = jest.fn();
const mockSync = jest.fn();
const mockReset = jest.fn();
let mockUser = "user", mockSession = 1, mockId = 0, mockFocused = true;
const mockAppState = new Set<(state: string) => void>();
const mockLeaveAlert = jest.fn();
const mockDispatch = jest.fn();
let mockPreventRemove: boolean;
let mockBlocked: (event: {data: {action: {type: string}}}) => void;
const mockIsCurrentSession = (owner: string, session: number) => owner === mockUser && session === mockSession;
jest.mock("react-native", () => ({
  View: "View", Text: "Text", Pressable: "Pressable", TextInput: "TextInput",
  Modal: "Modal", ActivityIndicator: "ActivityIndicator",
  ScrollView: "ScrollView", KeyboardAvoidingView: "KeyboardAvoidingView",
  Platform: { OS: "android" }, StyleSheet: { create: (styles: unknown) => styles },
  AppState: {addEventListener: (_event: string, listener: (state: string) => void) => {
    mockAppState.add(listener);
    return {remove: () => mockAppState.delete(listener)};
  }},
  Alert: {alert: (...args: unknown[]) => mockLeaveAlert(...args)},
  Keyboard: {isVisible: () => false, dismiss: jest.fn()},
}));
jest.mock("react-native-safe-area-context", () => ({ SafeAreaView: "SafeAreaView" }));
jest.mock("@react-navigation/elements", () => ({ useHeaderHeight: () => 88 }));
jest.mock("@react-navigation/native", () => {
  const navigation = {setOptions: (options: Parameters<typeof mockHeaderNavigation.setOptions>[0]) => mockHeaderNavigation.setOptions(options), dispatch: (...args: unknown[]) => mockDispatch(...args)};
  return {useNavigation: () => navigation, usePreventRemove: (prevent: boolean, handler: typeof mockBlocked) => {
    mockPreventRemove = prevent;
    mockBlocked = handler;
  }};
});
jest.mock("expo-router", () => ({
  useLocalSearchParams: () => ({}), useRouter: () => ({ push: mockPush }),
  useFocusEffect: (callback: () => void) => require("react").useEffect(
    () => mockFocused ? callback() : undefined, [callback, mockFocused]),
}));
jest.mock("expo-crypto", () => ({ randomUUID: () => `00000000-0000-4000-8000-${String(++mockId).padStart(12, "0")}` }));
jest.mock("react-hook-form", () => {
  const actual = jest.requireActual("react-hook-form");
  return { ...actual, useForm: (options: unknown) => {
    const methods = actual.useForm(options);
    const reset = require("react").useCallback((values: unknown) => {
      mockReset(values);
      methods.reset(values);
    }, [methods]);
    return { ...methods, reset };
  } };
});
jest.mock("@/context/colorThemeContext", () => ({ useColorTheme: () => ({ theme: {
  color: {}, spacing: { screenPadding: 16, lg: 16, buttonHeight: 48 }, fonts: {},
} }) }));
jest.mock("@/context/authContext", () => ({ useAuth: () => ({
  user: { id: mockUser }, sessionKey: mockSession, isCurrentSession: mockIsCurrentSession,
}) }));
jest.mock("@/context/workoutContext", () => ({ useWorkout: () => ({ insertWorkout: mockInsertWorkout }) }));
jest.mock("@/services/workoutService", () => ({ workoutService: { insertWorkout: jest.fn(), getWorkoutById: jest.fn() } }));
jest.mock("@/services/syncService", () => ({ syncService: { sync: mockSync } }));
jest.mock("@/services/exerciseService", () => ({ exerciseService: { getExercises: jest.fn() } }));
jest.mock("@/services/database", () => ({ getDB: jest.fn() }));
jest.mock("@/services/workoutTemplateService", () => ({
  ...jest.requireActual("@/services/workoutTemplateService"),
  workoutTemplateService: { listForLibrary: jest.fn(), get: jest.fn(), create: jest.fn(), update: jest.fn(), delete: jest.fn(), duplicate: jest.fn() },
}));
jest.mock("@react-native-picker/picker", () => ({ Picker: Object.assign(
  (props: any) => require("react").createElement("NativePicker", props),
  { Item: "NativePickerItem" },
) }));
jest.mock("../workoutTypePicker", () => ({ WorkoutTypePicker: (props: any) => {
  mockForm = require("react-hook-form").useFormContext();
  return require("react").createElement(jest.requireActual("../workoutTypePicker").WorkoutTypePicker, props);
} }));

// Preserve RHF updates while avoiding native exercise-library modal dependencies.
function mockBuilder(type: string) {
  const React = require("react");
  const { useFormContext, useWatch } = require("react-hook-form");
  const { control } = useFormContext();
  const rows = useWatch({ control, name: type === "cardio" ? "cardio_entries" : "exercises" });
  return React.createElement("View", { testID: `${type}-builder` }, rows.map((row: any) =>
    React.createElement("Text", { key: row.id, testID: "exercise-row" }, row.id)));
}
jest.mock("../strengthBuilder", () => ({ StrengthBuilder: () => mockBuilder("strength") }));
jest.mock("../addExerciseModal", () => ({ AddExerciseModal: () => null }));
jest.mock("../circuitBuilder", () => ({ CircuitBuilder: () => mockBuilder("circuit") }));
jest.mock("../cardioBuilder", () => ({ CardioBuilder: () => mockBuilder("cardio") }));
jest.mock("../openBuilder", () => ({ OpenBuilder: () => mockBuilder("open") }));
jest.mock("../descriptionInput", () => ({ DescriptionInput: () => null }));
jest.mock("../dateTimePicker", () => ({ DateTimePickerInput: () => null }));
jest.mock("../durationWheelPicker", () => () => null);
jest.mock("../perceivedEffort", () => ({ PerceivedEffortInput: () => null }));
jest.mock("../complete", () => ({ CompleteWorkoutButton: () => null }));

const host = (name: string) => name as Parameters<TestRenderer.ReactTestInstance["findByType"]>[0];
let tree: TestRenderer.ReactTestRenderer;
const typePicker = () => tree.root.findByType(host("NativePicker"));
async function mount(type: CreateWorkoutForm["workoutType"] = "strength") {
  await act(async () => { tree = TestRenderer.create(<CreateWorkout />); });
  await act(async () => typePicker().props.onValueChange(type));
}
const scroll = () => tree.root.findByProps({ testID: "create-workout-scroll" });
const alerts = (node: TestRenderer.ReactTestInstance) => node.findAllByProps({ accessibilityRole: "alert" });
const save = headerSave;
beforeEach(() => { jest.mocked(workoutService.getWorkoutById).mockResolvedValue(null); });
afterEach(async () => {
  await act(async () => tree?.unmount());
  jest.resetAllMocks();
  mockUser = "user";
  mockSession = 1;
  mockFocused = true;
});

it.each(["strength", "circuit", "cardio", "open"] as const)("keeps the %s header Save outside the growing scroll content", async type => {
  await mount(type);
  await act(async () => {
    if (type === "cardio") {
      mockForm.setValue("cardio_entries", Array.from({ length: 30 }, (_, i) => ({ id: `cardio-${i}` })) as any);
    } else {
      mockForm.setValue("exercises", Array.from({ length: 30 }, (_, i) => ({ id: `exercise-${i}`, sets: [] })) as any);
    }
  });
  expect(scroll().findAllByProps({ testID: "exercise-row" }).length).toBeGreaterThanOrEqual(30);
  expect(tree.root.findAllByProps({ testID: "create-workout-footer" })).toHaveLength(0);
  expect(tree.root.findAllByProps({ accessibilityLabel: "Save workout" })).toHaveLength(0);
  expect(save().props.accessibilityLabel).toBe("Save workout");
  expect(scroll().props.style).toMatchObject({ flexBasis: 0, flexShrink: 1, minHeight: 0 });
});

it("keeps growing circuit warnings scrollable without changing disabled-state validation", async () => {
  await mount("circuit");
  const name = tree.root.findByType(host("TextInput"));
  expect(save().props.disabled).toBe(true);
  await act(async () => name.props.onChangeText("Circuit workout"));
  expect(save().props.disabled).toBe(false);
  await act(async () => mockForm.setValue("circuit_rounds", Array.from({ length: 12 }, (_, i) => ({
    id: `circuit-${i}`, workout_id: "draft", round_number: 3, rest_after_round: 30,
  }))));
  expect(alerts(scroll())).toHaveLength(12);
  expect(save().props.disabled).toBe(true);
  expect(save().props.accessibilityState.disabled).toBe(true);
  await act(async () => mockForm.setValue("circuit_rounds", []));
  expect(save().props.disabled).toBe(false);
  expect(mockForm.getValues("name")).toBe("Circuit workout");
});

it.each(["android", "ios"])("keeps the header Save outside keyboard avoidance with the navigation offset on %s", async os => {
  const previousOS = Platform.OS;
  Object.defineProperty(Platform, "OS", { value: os, configurable: true });
  try {
    await mount();
    const keyboard = tree.root.findByType(host("KeyboardAvoidingView"));
    expect(keyboard.props.behavior).toBe(os === "ios" ? "padding" : "height");
    expect(keyboard.props.keyboardVerticalOffset).toBe(88);
    expect(keyboard.findAllByProps({ accessibilityLabel: "Save workout" })).toHaveLength(0);
    expect(scroll().props.keyboardShouldPersistTaps).toBe("handled");
    expect(scroll().props.nestedScrollEnabled).toBe(true);
    expect(tree.root.findByType(host("SafeAreaView")).props.edges).toEqual(["bottom"]);
    expect(save().props.style({ pressed: false }).height).toBeGreaterThanOrEqual(44);
    expect(save().props.children.props.style.height).toBe(36);
  } finally { Object.defineProperty(Platform, "OS", { value: previousOS, configurable: true }); }
});

const templateService = jest.mocked(workoutTemplateService);
const catalog = jest.mocked(exerciseService.getExercises);
const persistWorkout = jest.mocked(workoutService.insertWorkout);
const press = async (title: string) => {
  const button = tree.root.findAllByType(AppButton).find(node => node.props.title === title);
  expect(button).toBeDefined();
  expect(button!.props.disabled).not.toBe(true);
  await act(async () => button!.props.onPress());
};
const screenText = () => tree.root.findAllByType(host("Text"))
  .map(node => [node.props.children].flat(Infinity).join("")).join(" ");
const androidBack = async () => {
  await act(async () => tree.root.findByType(host("Modal")).props.onRequestClose());
};
const templateFixture = (kind: "strength" | "cardio" | "circuit" | "compound" = "strength"): WorkoutTemplate => {
  const source = recoveryFixture(kind === "compound" ? "strength" : kind, "source");
  if (kind === "cardio") source.exercises = [];
  if (kind === "compound") {
    source.exercises.forEach(exercise => { exercise.group_type = "compound_set"; });
  }
  return {
    id: "template", userId: mockUser, name: "Training plan", description: null,
    workoutType: kind === "compound" ? "strength" : kind, payloadVersion: 1,
    content: workoutToTemplateContent(source), revision: 2, revisionId: "revision",
    serverRevision: null, createdAt: "2035-01-01T00:00:00Z", updatedAt: "2035-01-01T00:00:00Z", deletedAt: null,
  };
};
function stubTemplate(template = templateFixture()) {
  templateService.listForLibrary.mockResolvedValue({ templates: [template], hasUnavailableTemplates: false });
  templateService.get.mockResolvedValue(template);
  catalog.mockResolvedValue([{ id: "catalog", validUnits: ["reps", "weight", "time", "distance"] } as Awaited<ReturnType<typeof exerciseService.getExercises>>[number]]);
}
async function previewTemplate() {
  await press("Use Template");
  await press("Preview Training plan");
}

it.each(["strength", "cardio", "circuit", "compound"] as const)("previews and applies %s in one form reset with fresh IDs", async kind => {
  const template = templateFixture(kind);
  stubTemplate(template);
  await mount("Select workout");
  const scheduled = "2040-06-08T18:35:00.000Z";
  const destination = mockForm.getValues("id");
  await act(async () => mockForm.setValue("scheduled_datetime", scheduled));

  await previewTemplate();
  expect(templateService.listForLibrary).toHaveBeenCalledWith("user");
  expect(screenText()).toContain("Starting workout name: Baseline");
  expect(templateService.get).not.toHaveBeenCalled();
  expect(mockForm.getValues("name")).toBe("");
  await press("Apply template");

  expect(tree.root.findAllByType(host("Modal"))).toHaveLength(0);
  expect(templateService.get).toHaveBeenCalledWith("user", template.id);
  expect(mockReset).toHaveBeenCalledTimes(1);
  const form = mockForm.getValues();
  expect(form).toMatchObject({
    id: destination, scheduled_datetime: scheduled, name: "Baseline", duration: 35,
    workoutType: template.workoutType, is_completed: 0,
  });
  expect(typePicker().props.selectedValue).toBe(template.workoutType);
  expect(tree.root.findByProps({ testID: `${template.workoutType}-builder` })).toBeDefined();
  // A native event echoing the selected value must leave the copied arrays intact.
  await act(async () => typePicker().props.onValueChange(template.workoutType));
  expect(mockForm.getValues()).toEqual(form);
  expect(mockReset).toHaveBeenCalledTimes(1);
  const [entry] = form.cardio_entries!;
  expect(entry).toMatchObject({ workout_id: destination, duration: 10, heart_rate_zone: "z4", is_finisher: 1 });
  expect(entry.intervals![0]).toMatchObject({ cardio_entry_id: entry.id, work_duration: 30, rest_duration: 15 });
  const ids = [destination, entry.id, entry.intervals![0].id];
  if (kind === "cardio") {
    expect(form.exercises).toEqual([]);
    expect(catalog).not.toHaveBeenCalled();
  } else {
    expect(catalog).toHaveBeenCalledTimes(1);
    const [first, second] = form.exercises!;
    expect(first.group_id).toBe(second.group_id);
    expect(first.group_type).toBe(kind === "compound" ? "compound_set" : kind === "circuit" ? "circuit" : "superset");
    expect(first).toMatchObject({ workout_id: destination, exercise_id: "catalog", sets: [{ reps: 8, weight: 42.5, workout_exercise_id: first.id }] });
    ids.push(first.id, second.id, first.sets[0].id, second.sets[0].id, first.group_id!);
    if (kind === "circuit") {
      expect(form.circuit_rounds).toEqual([expect.objectContaining({
        id: first.circuit_id, workout_id: destination, round_number: 3, rest_after_round: 60,
      })]);
    }
  }
  expect(new Set(ids).size).toBe(ids.length);
  for (const id of ids) expect(id).toMatch(/^00000000-0000-4000-8000-\d{12}$/);
  expect(persistWorkout).not.toHaveBeenCalled();
  expect(mockSync).not.toHaveBeenCalled();
});

it("preserves edited form values when selection, preview or replacement is canceled", async () => {
  stubTemplate();
  await mount("cardio");
  await act(async () => {
    mockForm.setValue("name", "My draft");
    mockForm.setValue("scheduled_datetime", "2040-01-01T06:45");
  });
  const before = mockForm.getValues();
  await previewTemplate();
  await press("Apply template");
  expect(screenText()).toContain("Replace workout draft?");
  expect(templateService.get).not.toHaveBeenCalled();
  await press("Cancel replacement");
  expect(screenText()).toContain("Starting workout name: Baseline");
  await androidBack();
  await press("Cancel template selection");
  expect(mockForm.getValues()).toEqual(before);

  await previewTemplate();
  await press("Apply template");
  await press("Replace and apply template");
  expect(mockForm.getValues()).toMatchObject({ name: "Baseline", workoutType: "strength", scheduled_datetime: before.scheduled_datetime });
});

it.each(["catalog", "tracking", "unsupported", "changed"] as const)("handles %s safely without resetting the draft", async failure => {
  const template = templateFixture();
  stubTemplate(template);
  templateService.listForLibrary.mockResolvedValueOnce({ templates: [template], hasUnavailableTemplates: true });
  if (failure === "catalog") catalog.mockResolvedValueOnce([]);
  if (failure === "tracking") catalog.mockResolvedValueOnce([{id: "catalog", validUnits: ["reps"]} as Awaited<ReturnType<typeof catalog>>[number]]);
  if (failure === "unsupported") templateService.get.mockRejectedValueOnce(new WorkoutTemplateStoredDataError(new Error("private payload")));
  if (failure === "changed") templateService.get.mockResolvedValueOnce({ ...template, revision: 3 });
  await mount("cardio");
  const before = mockForm.getValues();
  await press("Use Template");
  expect(screenText()).toContain("Some saved templates could not be loaded");
  await press("Preview Training plan");
  await press("Apply template");
  expect(screenText()).toContain({
    catalog: "unavailable in your local catalog",
    tracking: "Choose a catalog tracking combination",
    unsupported: "damaged or uses an unsupported format",
    changed: "changed or is unavailable",
  }[failure]);
  expect(screenText()).not.toContain("private payload");
  expect(mockForm.getValues()).toEqual(before);
  expect(persistWorkout).not.toHaveBeenCalled();
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

it.each(["account switch", "session replacement", "blur", "cancel"] as const)("ignores in-flight application after %s", async action => {
  stubTemplate();
  const pending = deferred<Awaited<ReturnType<typeof catalog>>>();
  catalog.mockReturnValueOnce(pending.promise);
  await mount("Select workout");
  await previewTemplate();
  await press("Apply template");
  expect(catalog).toHaveBeenCalledTimes(1);
  if (action === "cancel") {
    await androidBack();
  } else {
    if (action === "account switch") mockUser = "other";
    if (action === "session replacement") mockSession++;
    if (action === "blur") mockFocused = false;
    await act(async () => tree.update(<CreateWorkout />));
  }
  await act(async () => pending.resolve(await catalog()));
  expect(mockForm.getValues("name")).toBe("");
  expect(mockForm.getValues("exercises")).toEqual([]);
  expect(persistWorkout).not.toHaveBeenCalled();
});

it("ignores an old account's list when a new account opens its picker", async () => {
  const old = templateFixture();
  const pending = deferred<Awaited<ReturnType<typeof templateService.listForLibrary>>>();
  templateService.listForLibrary.mockReturnValueOnce(pending.promise)
    .mockResolvedValueOnce({ templates: [], hasUnavailableTemplates: false });
  await mount("Select workout");
  await press("Use Template");
  mockUser = "other";
  await act(async () => tree.update(<CreateWorkout />));
  await press("Use Template");
  await act(async () => pending.resolve({ templates: [old], hasUnavailableTemplates: true }));
  expect(templateService.listForLibrary.mock.calls).toEqual([["user"], ["other"]]);
  expect(screenText()).toContain("No templates available");
  expect(screenText()).not.toContain("Training plan");
  expect(screenText()).not.toContain("Some saved templates");
});

it("edits copied values and sends an independent workout through the existing save action", async () => {
  const template = templateFixture();
  const original = JSON.parse(JSON.stringify(template));
  stubTemplate(template);
  persistWorkout.mockResolvedValue({ success: true, data: null });
  await mount("Select workout");
  await previewTemplate();
  await press("Apply template");
  const [first, second] = mockForm.getValues("exercises")!;
  await act(async () => {
    tree.root.findByType(host("TextInput")).props.onChangeText("Edited workout");
    mockForm.setValue("exercises.0.sets.0.reps", 12);
    mockForm.setValue("exercises", [second, mockForm.getValues("exercises.0")!]);
  });
  expect(persistWorkout).not.toHaveBeenCalled();
  await act(async () => save().props.onPress());
  expect(persistWorkout).toHaveBeenCalledTimes(1);
  expect(persistWorkout).toHaveBeenCalledWith(expect.objectContaining({
    id: mockForm.getValues("id"), user_id: "user", name: "Edited workout",
    exercises: [expect.objectContaining({ id: second.id }),
      expect.objectContaining({ id: first.id, sets: [expect.objectContaining({ reps: 12 })] })],
  }), "user");
  expect(mockPush).toHaveBeenCalledWith("/(app)/main/home");
  expect(template).toEqual(original);
  expect(templateService.create).not.toHaveBeenCalled();
  expect(templateService.update).not.toHaveBeenCalled();
  expect(templateService.delete).not.toHaveBeenCalled();
  expect(templateService.duplicate).not.toHaveBeenCalled();
  expect(mockSync).not.toHaveBeenCalled();
});

const draftKey = createWorkoutDraftKey("user");
const readDraft = async () => JSON.parse((await AsyncStorage.getItem(draftKey)) ?? "null");
const background = async () => { await act(async () => { mockAppState.forEach(listener => listener("background")); }); };
async function reopen() {
  await act(async () => tree.unmount());
  await act(async () => { tree = TestRenderer.create(<CreateWorkout />); });
}

it.each(["strength", "cardio", "circuit"] as const)("restores a %s draft only after confirmation on a fresh mount", async type => {
  await mount(type);
  const {user_id, ...form} = recoveryFixture(type, mockForm.getValues("id"), "user");
  if (type === "cardio") form.exercises = [];
  else form.exercises[0].sets = [];
  await act(async () => mockForm.reset(form));
  await background();
  expect(await readDraft()).toEqual({version: 1, ownerId: "user", state: "draft", values: form});
  await reopen();
  expect(screenText()).toContain("Recover unfinished workout?");
  expect(tree.root.findAllByType(host("NativePicker"))).toHaveLength(0);
  await press("Restore Draft");
  expect(JSON.parse(JSON.stringify(mockForm.getValues()))).toEqual(form);
  expect(mockPreventRemove).toBe(true);
  expect(persistWorkout).not.toHaveBeenCalled();
  expect(mockSync).not.toHaveBeenCalled();
});

it("debounces form changes and uses a tombstone for intentional navigation discard", async () => {
  jest.useFakeTimers();
  try {
    await mount();
    await act(async () => mockForm.setValue("name", "First edit"));
    await act(async () => jest.advanceTimersByTime(200));
    await act(async () => mockForm.setValue("name", "Latest edit"));
    await act(async () => jest.advanceTimersByTime(349));
    expect(await readDraft()).toBeNull();
    await act(async () => jest.advanceTimersByTime(1));
    expect((await readDraft()).values.name).toBe("Latest edit");
    await act(async () => mockForm.setValue("name", "Pending edit"));
    const action = {type: "GO_BACK"};
    await act(async () => mockBlocked({data: {action}}));
    expect(mockLeaveAlert).toHaveBeenCalledWith("Unsaved Changes", expect.any(String), expect.any(Array), {cancelable: false});
    await act(async () => mockLeaveAlert.mock.calls.at(-1)![2][0].onPress());
    expect(mockDispatch).not.toHaveBeenCalled();
    expect(mockForm.getValues("name")).toBe("Pending edit");
    await act(async () => mockBlocked({data: {action}}));
    await act(async () => mockLeaveAlert.mock.calls.at(-1)![2][1].onPress());
    await act(async () => jest.advanceTimersByTime(1000));
    expect(mockDispatch).toHaveBeenCalledWith(action);
    expect((await readDraft()).state).toBe("cleared");
    await reopen();
    expect(screenText()).not.toContain("Restore Draft");
  } finally {
    jest.useRealTimers();
  }
});

it("discards a recovered draft without restoring it or recreating it on remount", async () => {
  await mount();
  await act(async () => mockForm.setValue("name", "To discard"));
  await reopen(); // Unmount flushes the edit before the next editor's read.
  expect(screenText()).toContain("To discard");
  await press("Discard Draft");
  expect(mockForm.getValues("name")).toBe("");
  expect((await readDraft()).state).toBe("cleared");
  await reopen();
  expect(screenText()).not.toContain("Restore Draft");
});

it("backs up a failed save and clears the draft after a successful retry", async () => {
  await mount();
  await act(async () => mockForm.setValue("name", "Still here"));
  persistWorkout.mockResolvedValueOnce({success: false, error: "Disk full"});
  await act(async () => save().props.onPress());
  expect((await readDraft()).values.name).toBe("Still here");
  await reopen();
  await press("Restore Draft");
  persistWorkout.mockResolvedValueOnce({success: true, data: null});
  await act(async () => save().props.onPress());
  expect((await readDraft()).state).toBe("cleared");
  expect(mockPush).toHaveBeenCalledTimes(1);
  expect(mockPush).toHaveBeenCalledWith("/(app)/main/home");
  await reopen();
  expect(screenText()).not.toContain("Restore Draft");
});

it("suppresses a leftover draft whose workout already committed before cleanup", async () => {
  await mount();
  await act(async () => mockForm.setValue("name", "Already committed"));
  const id = mockForm.getValues("id");
  jest.mocked(workoutService.getWorkoutById).mockResolvedValueOnce(recoveryFixture("strength", id));
  await reopen();
  expect(workoutService.getWorkoutById).toHaveBeenCalledWith("user", id);
  expect(screenText()).not.toContain("Restore Draft");
  expect((await readDraft()).state).toBe("cleared");
  expect(persistWorkout).not.toHaveBeenCalled();
});

it("ignores a draft read from an account that switched while storage was pending", async () => {
  const pending = deferred<string | null>();
  jest.mocked(AsyncStorage.getItem).mockReturnValueOnce(pending.promise);
  await act(async () => { tree = TestRenderer.create(<CreateWorkout />); });
  mockUser = "other"; mockSession++;
  await act(async () => tree.update(<CreateWorkout />));
  await act(async () => pending.resolve(JSON.stringify({version: 1, ownerId: "user", state: "draft",
    values: {...recoveryFixture(), name: "Private draft"}})));
  expect(screenText()).not.toContain("Private draft");
  expect(screenText()).not.toContain("Restore Draft");
  expect(mockForm.getValues("name")).toBe("");
  expect(workoutService.getWorkoutById).not.toHaveBeenCalled();
});

it.each(["version", "owner", "relationship", "date"] as const)("safely rejects a draft with invalid %s", async failure => {
  const values = recoveryFixture("circuit");
  if (failure === "relationship") values.exercises[0].sets[0].workout_exercise_id = "wrong-parent";
  if (failure === "date") values.scheduled_datetime = "invalid";
  await AsyncStorage.setItem(draftKey, JSON.stringify({version: failure === "version" ? 2 : 1,
    ownerId: failure === "owner" ? "other" : "user", state: "draft", values}));
  await act(async () => { tree = TestRenderer.create(<CreateWorkout />); });
  expect(screenText()).toContain("invalid or uses an unsupported version");
  expect(screenText()).not.toContain("Restore Draft");
  expect(workoutService.getWorkoutById).not.toHaveBeenCalled();
  await press("Discard Draft");
  expect((await readDraft()).state).toBe("cleared");
});
