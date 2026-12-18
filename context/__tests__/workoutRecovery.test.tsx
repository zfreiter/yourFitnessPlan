import React from "react";
import TestRenderer, {act} from "react-test-renderer";
import {FormProvider, useForm, type UseFormReturn} from "react-hook-form";
import AsyncStorage from "@react-native-async-storage/async-storage";
import {WorkoutSessionProvider, useWorkoutSession, type WorkoutSessionContextType} from "../WorkoutSessionContext";
import {workoutService} from "@/services/workoutService";
import {WorkoutRecoveryStore, workoutRecoveryStore, recoveryKey, cloneWorkout, expectedRecoveryCommit} from "@/services/workoutRecovery";
import {recoveryFixture} from "@/test-utils/workoutRecoveryFixture";
import type {Workout} from "@/types/interfaces/types";
import {WorkoutConflictError} from "@/utils/workoutBaseline";
import {SaveAsTemplate} from "@/features/workout-session/components/SaveAsTemplate";
import {AppButton} from "@/components/button";
import {exerciseService} from "@/services/exerciseService";
import {workoutTemplateService} from "@/services/workoutTemplateService";
import {validateWorkoutTemplateContent} from "@/utils/workoutTemplateValidation";

const mockAuth = {user: {id: "user"}, sessionKey: 0,
  isCurrentSession: (owner: string, key: number) => mockAuth.user.id === owner && mockAuth.sessionKey === key};
const mockBackground = new Set<(state: string) => void>();
const mockInsert = jest.fn(), mockReport = jest.fn();
jest.mock("react-native", () => ({View: "View", Text: "Text", Pressable: "Pressable", ScrollView: "ScrollView",
  Modal: "Modal", TextInput: "TextInput", StyleSheet: {create: (styles: unknown) => styles},
  AppState: {addEventListener: (_name: string, callback: (state: string) => void) => { mockBackground.add(callback); return {remove: () => mockBackground.delete(callback)}; }},
}));
jest.mock("@/context/authContext", () => ({useAuth: () => mockAuth}));
jest.mock("@/context/workoutContext", () => ({useWorkout: () => ({insertWorkout: mockInsert, reportCommittedReloadFailure: mockReport})}));
jest.mock("@/services/workoutService", () => ({workoutService: {getWorkoutById: jest.fn(), updateWorkout: jest.fn()}}));
jest.mock("@/services/exerciseService", () => ({exerciseService: {getExercises: jest.fn()}}));
jest.mock("@/services/workoutTemplateService", () => ({workoutTemplateService: {create: jest.fn()}}));
jest.mock("@/context/colorThemeContext", () => ({useColorTheme: () => ({theme: {color: {}, fonts: {}, spacing: {}}})}));

let form: UseFormReturn<Workout>, session: WorkoutSessionContextType;
let picker: UseFormReturn<{selections: Workout["exercises"]}>;
let trees: TestRenderer.ReactTestRenderer[];
function Probe() { session = useWorkoutSession(); return <React.Fragment>EDITOR_READY</React.Fragment>; }
function LocalPicker() {
  picker = useForm({defaultValues: {selections: [] as Workout["exercises"]}});
  return <FormProvider {...picker}><React.Fragment>PICKER</React.Fragment></FormProvider>;
}
function Harness({workout, withPicker = false, withTemplate = false}: {workout: Workout; withPicker?: boolean; withTemplate?: boolean}) {
  form = useForm<Workout>({defaultValues: workout});
  return <FormProvider {...form}><WorkoutSessionProvider workout={workout}><Probe />{withPicker && <LocalPicker />}
    {withTemplate && <SaveAsTemplate workoutId={workout.id} ownerId={workout.user_id} />}
  </WorkoutSessionProvider></FormProvider>;
}
async function mount(workout = recoveryFixture(), withTemplate = false) {
  let tree!: TestRenderer.ReactTestRenderer;
  await act(async () => { tree = TestRenderer.create(<Harness workout={workout} withTemplate={withTemplate} />); });
  trees.push(tree); return tree;
}
async function edit(name = "Local draft") { await act(async () => { form.setValue("name", name); }); }
async function flush() { await act(async () => { await workoutRecoveryStore.idle(); }); }
const raw = async (id = "workout", user = "user") => JSON.parse((await AsyncStorage.getItem(recoveryKey(user, id)))!);
async function seed(base: Workout, values: Workout) {
  const writer = new WorkoutRecoveryStore(AsyncStorage).acquire(base.user_id, base.id)!;
  await writer.load(); writer.capture(base, values); await writer.flush(); writer.release();
}
function deferred<T = any>() { let resolve!: (value: T) => void; const promise = new Promise<T>(done => { resolve = done; }); return {promise, resolve}; }
beforeEach(() => {
  trees = []; mockAuth.user = {id: "user"}; mockAuth.sessionKey = 0;
  jest.mocked(workoutService.getWorkoutById).mockImplementation(async (owner, id) => recoveryFixture("strength", id, owner));
  jest.mocked(workoutService.updateWorkout).mockReset(); mockInsert.mockClear(); mockReport.mockClear();
  jest.mocked(exerciseService.getExercises).mockReset().mockResolvedValue([{id: "catalog"}] as Awaited<ReturnType<typeof exerciseService.getExercises>>);
  jest.mocked(workoutTemplateService.create).mockReset().mockImplementation(async () => ({} as Awaited<ReturnType<typeof workoutTemplateService.create>>));
});
afterEach(async () => { await act(async () => { trees.forEach(tree => tree.unmount()); }); await workoutRecoveryStore.idle(); jest.restoreAllMocks(); });

const templateButton = (tree: TestRenderer.ReactTestRenderer, title: string) =>
  tree.root.findAllByType(AppButton).find(button => button.props.title === title)!.props.onPress as () => Promise<void>;
const templateInput = (tree: TestRenderer.ReactTestRenderer, label = "Template name") =>
  tree.root.findByProps({accessibilityLabel: label});
const templateMessage = (tree: TestRenderer.ReactTestRenderer, message: string) =>
  tree.root.findAllByType("Text" as any).some(text => text.props.children === message);

it("converts an unchanged saved workout and keeps its editor clean", async () => {
  const base = recoveryFixture();
  const tree = await mount(base, true);
  await act(templateButton(tree, "Save as Template"));
  expect(templateInput(tree).props.value).toBe(base.name);
  await act(templateButton(tree, "Save Template"));
  expect(workoutTemplateService.create).toHaveBeenCalledWith("user", expect.objectContaining({
    name: base.name, description: null, content: expect.objectContaining({version: 1, name: base.name, duration: base.duration}),
  }), expect.any(Function));
  expect(templateMessage(tree, "Template saved.")).toBe(true);
  expect(form.getValues()).toEqual(base);
  expect(session.hasUnsavedChanges).toBe(false);
  expect(await AsyncStorage.getItem(recoveryKey("user", "workout"))).toBeNull();
  expect(workoutService.updateWorkout).not.toHaveBeenCalled();
});

it.each(["strength", "cardio", "circuit"] as const)("copies unsaved %s content and leaves the editor and recovery draft intact", async type => {
  const base = recoveryFixture(type);
  if (type === "cardio") base.exercises = [];
  const tree = await mount(base, true);
  await act(async () => {
    form.setValue("name", "Unsaved workout name");
    if (type !== "cardio") {
      form.setValue("exercises.0.sets.0.reps", 17);
      form.setValue("exercises.0.sets.0.weight", 52.75);
    }
    if (type === "circuit") form.setValue("circuit_rounds.0.rest_after_round", 95);
    form.setValue("cardio_entries.0.intervals.0.work_duration", 64);
    form.setValue("cardio_entries.0.distance", 2.4);
  });
  await flush();
  const before = await AsyncStorage.getItem(recoveryKey("user", "workout"));
  const values = cloneWorkout(form.getValues());
  expect(before).not.toBeNull();
  await act(templateButton(tree, "Save as Template"));
  expect(templateInput(tree).props.value).toBe("Unsaved workout name");
  await act(async () => {
    templateInput(tree).props.onChangeText("  Library name  ");
    templateInput(tree, "Template description").props.onChangeText("Library description");
  });
  await act(templateButton(tree, "Save Template"));
  const [owner, input] = jest.mocked(workoutTemplateService.create).mock.calls[0];
  validateWorkoutTemplateContent(input.content);
  expect([owner, input.name, input.description]).toEqual(["user", "Library name", "Library description"]);
  expect(input.content).toMatchObject({workoutType: type, name: values.name, description: values.description,
    cardio_entries: [{activity: "sprint", duration: 10, distance: 2.4, entry_order: 1, intervals: [{interval_order: 1, work_duration: 64, rest_duration: 15}]}]});
  if (type !== "cardio") {
    const [first, second] = input.content.exercises;
    expect(first).toMatchObject({exercise_id: "catalog", validUnits: values.exercises[0].validUnits,
      exercise_order: 0, sets: [{set_order: 1, reps: 17, weight: 52.75}]});
    expect(second).toMatchObject({exercise_order: 1, group_key: first.group_key});
    if (type === "circuit") {
      expect(input.content.circuit_rounds).toEqual([expect.objectContaining({key: first.circuit_key, round_number: 3, rest_after_round: 95})]);
      expect(second.circuit_key).toBe(first.circuit_key);
    } else expect(first.group_type).toBe("superset");
  } else expect(exerciseService.getExercises).not.toHaveBeenCalled();
  expect(session.hasUnsavedChanges).toBe(true);
  expect(form.getValues()).toEqual(values);
  expect(await AsyncStorage.getItem(recoveryKey("user", "workout"))).toBe(before);
  expect(workoutService.updateWorkout).not.toHaveBeenCalled();
  expect(mockInsert).not.toHaveBeenCalled();
});

it("validates the name and lets users cancel without saving", async () => {
  const tree = await mount(recoveryFixture(), true);
  await act(templateButton(tree, "Save as Template"));
  await act(async () => templateInput(tree).props.onChangeText("  "));
  await act(templateButton(tree, "Save Template"));
  expect(templateMessage(tree, "Enter a template name.")).toBe(true);
  expect(exerciseService.getExercises).not.toHaveBeenCalled();
  await act(templateButton(tree, "Cancel"));
  expect(tree.root.findAllByProps({accessibilityLabel: "Template name"})).toHaveLength(0);
  expect(workoutTemplateService.create).not.toHaveBeenCalled();
});

it("rejects missing catalog IDs and malformed parent references before writing", async () => {
  const tree = await mount(recoveryFixture(), true);
  jest.mocked(exerciseService.getExercises).mockResolvedValueOnce([]);
  await act(templateButton(tree, "Save as Template"));
  await act(templateButton(tree, "Save Template"));
  expect(templateMessage(tree, "This workout contains exercises that are unavailable in your local catalog.")).toBe(true);
  await act(async () => form.setValue("exercises.0.sets.0.workout_exercise_id", "wrong-parent"));
  await act(templateButton(tree, "Save Template"));
  expect(templateMessage(tree, "This workout contains invalid or unsupported template content.")).toBe(true);
  expect(workoutTemplateService.create).not.toHaveBeenCalled();
});

it("ignores duplicate submissions and keeps the dialog open for retry after persistence fails", async () => {
  const tree = await mount(recoveryFixture(), true);
  const failure = deferred();
  jest.mocked(workoutTemplateService.create).mockImplementationOnce(async () => {
    await failure.promise;
    throw new Error("Write failure");
  });
  await act(templateButton(tree, "Save as Template"));
  await act(async () => {
    const submit = templateButton(tree, "Save Template");
    void submit();
    void submit();
  });
  expect(workoutTemplateService.create).toHaveBeenCalledTimes(1);
  expect(tree.root.findAllByType(AppButton).find(button => button.props.title === "Saving template…")?.props.disabled).toBe(true);
  await act(async () => failure.resolve(undefined));
  expect(templateMessage(tree, "Could not save the template. Try again.")).toBe(true);
  expect(templateInput(tree).props.value).toBe("Baseline");
  await act(templateButton(tree, "Save Template"));
  expect(workoutTemplateService.create).toHaveBeenCalledTimes(2);
  expect(templateMessage(tree, "Template saved.")).toBe(true);
});

it("drops a pending catalog result after an account switch, even before React renders it", async () => {
  const base = recoveryFixture();
  const tree = await mount(base, true);
  const catalog = deferred<Awaited<ReturnType<typeof exerciseService.getExercises>>>();
  jest.mocked(exerciseService.getExercises).mockReturnValueOnce(catalog.promise);
  await act(templateButton(tree, "Save as Template"));
  await act(async () => { void templateButton(tree, "Save Template")(); });
  mockAuth.user = {id: "other"};
  mockAuth.sessionKey++;
  await act(async () => catalog.resolve([]));
  expect(workoutTemplateService.create).not.toHaveBeenCalled();
  await act(async () => tree.update(<Harness workout={base} withTemplate />));
  expect(templateMessage(tree, "Save as Template")).toBe(false);
});

it.each(["strength", "cardio", "circuit"] as const)("automatically restores all %s fields before mounting the editor", async type => {
  const base = recoveryFixture(type), values = cloneWorkout(base); values.name = "Recovered";
  values.exercises[0].sets[0].reps = 99; values.cardio_entries[0].intervals[0].notes = "Unsaved interval";
  await seed(base, values); jest.mocked(workoutService.getWorkoutById).mockResolvedValue(base);
  const tree = await mount(base);
  expect(form.getValues()).toEqual(values);
  expect(session.hasUnsavedChanges).toBe(true);
  expect(tree.root.findAllByType("Text" as any).some(node => node.props.children === "Unsaved workout progress restored")).toBe(true);
  expect(workoutService.updateWorkout).not.toHaveBeenCalled();
});

it("captures without Save, flushes background updates, and restores after a new mount", async () => {
  const base = recoveryFixture(); const tree = await mount(base);
  await edit("No Save pressed");
  await act(async () => {
    form.setValue("description", "Last frame before background");
    mockBackground.forEach(callback => callback("background"));
  });
  await flush(); expect((await raw()).values.description).toBe("Last frame before background");
  await act(async () => { tree.unmount(); });
  await mount(base); expect(form.getValues("name")).toBe("No Save pressed");
  expect(form.getValues("description")).toBe("Last frame before background");
  expect(workoutService.updateWorkout).not.toHaveBeenCalled();
});

it("coalesces grouped synchronous changes and does not capture a half-added pair", async () => {
  const base = recoveryFixture(); await mount(base);
  const first = cloneWorkout(base.exercises[0] as any) as any; first.id = "new-a"; first.group_id = "new-pair"; first.sets = [];
  const second = {...first, id: "new-b"};
  await act(async () => {
    form.setValue("exercises", [...base.exercises, first]);
    form.setValue("exercises", [...base.exercises, first, second]);
  }); await flush();
  expect((await raw()).values.exercises.map((exercise: any) => exercise.id)).toEqual(["workout-a", "workout-b", "new-a", "new-b"]);
});

it("never persists temporary nested-picker selections that are canceled", async () => {
  const base = recoveryFixture(), tree = await mount(base);
  await act(async () => { tree.update(<Harness workout={base} withPicker />); });
  await act(async () => { picker.setValue("selections", base.exercises); });
  await act(async () => { tree.update(<Harness workout={base} />); }); await flush();
  expect(await AsyncStorage.getItem(recoveryKey("user", "workout"))).toBeNull();
  expect(session.hasUnsavedChanges).toBe(false);
});

it("keeps distinct drafts for independently opened workouts", async () => {
  const first = await mount(); await edit("First workout draft"); await flush();
  const secondBase = recoveryFixture("cardio", "second");
  await mount(secondBase); await edit("Second workout draft"); await flush();
  expect((await raw()).values.name).toBe("First workout draft");
  expect((await raw("second")).values.name).toBe("Second workout draft");
  await act(async () => { first.unmount(); });
});

it("preserves conflicting drafts for read-only review and blocks overwriting the newer workout", async () => {
  const base = recoveryFixture(); await seed(base, {...base, name: "Old draft"});
  const before = await AsyncStorage.getItem(recoveryKey("user", "workout"));
  jest.mocked(workoutService.getWorkoutById).mockResolvedValue({...base, name: "Independent commit"});
  const tree = await mount(base);
  expect(form.getValues("name")).toBe("Independent commit");
  await act(async () => { expect((await session.saveWorkout()).success).toBe(false); });
  expect(workoutService.updateWorkout).not.toHaveBeenCalled();
  expect(await AsyncStorage.getItem(recoveryKey("user", "workout"))).toBe(before);
  expect(tree.root.findByProps({accessibilityLabel: "Review stored workout progress"})).toBeDefined();
  await act(async () => { expect(await session.discardChanges()).toBe(true); });
  expect((await raw()).state).toBe("cleared"); expect(session.hasUnsavedChanges).toBe(false);
});

it("preserves corrupt records and deleted-workout records without opening them for edits", async () => {
  const key = recoveryKey("user", "workout"); await AsyncStorage.setItem(key, "{corrupt");
  const tree = await mount(); expect(session.hasUnsavedChanges).toBe(true);
  await act(async () => { expect((await session.saveWorkout()).success).toBe(false); });
  expect(await AsyncStorage.getItem(key)).toBe("{corrupt");
  await act(async () => { tree.unmount(); });
  await AsyncStorage.setItem(key, ""); const base = recoveryFixture(); await seed(base, {...base, name: "Deleted workout progress"});
  jest.mocked(workoutService.getWorkoutById).mockResolvedValue(null);
  const missing = await mount(base);
  expect(missing.root.findAllByType(Probe)).toHaveLength(0);
  expect((await raw()).values.name).toBe("Deleted workout progress");
});

it("does not apply delayed hydration after an account or form scope change", async () => {
  const base = recoveryFixture(), delayed = deferred<Workout>(); await seed(base, {...base, name: "User A progress"});
  jest.mocked(workoutService.getWorkoutById).mockReturnValueOnce(delayed.promise);
  const tree = await mount(base);
  expect(tree.root.findAllByType(Probe)).toHaveLength(0);
  const other = recoveryFixture("strength", "other", "other-user"); mockAuth.user = {id: "other-user"}; mockAuth.sessionKey++;
  await act(async () => { tree.update(<Harness workout={other} />); });
  await act(async () => { delayed.resolve(base); });
  expect(form.getValues("name")).not.toBe("User A progress");
  expect((await raw()).values.name).toBe("User A progress");
});

it("immediately hides preserved-review values when the account scope changes", async () => {
  const base = recoveryFixture(); await seed(base, {...base, name: "Private old-account draft"});
  jest.mocked(workoutService.getWorkoutById).mockResolvedValue({...base, name: "Independent saved version"});
  const tree = await mount(base);
  expect(tree.root.findAllByProps({accessibilityLabel: "Review stored workout progress"})).toHaveLength(1);
  mockAuth.user = {id: "other-user"}; mockAuth.sessionKey++;
  await act(async () => { tree.update(<Harness workout={recoveryFixture("strength", "other", "other-user")} />); });
  expect(tree.root.findAllByProps({accessibilityLabel: "Review stored workout progress"})).toHaveLength(0);
  expect(JSON.stringify(tree.toJSON())).not.toContain("Private old-account draft");
});

it("rejects hydration if programmatic new edits arrived while the committed read was pending", async () => {
  const base = recoveryFixture(), delayed = deferred<Workout>(); await seed(base, {...base, name: "Stored"});
  jest.mocked(workoutService.getWorkoutById).mockReturnValueOnce(delayed.promise);
  await mount(base);
  await edit("Edit during hydration");
  await act(async () => { delayed.resolve(base); });
  expect(form.getValues("name")).toBe("Edit during hydration");
  expect(session.hasUnsavedChanges).toBe(true);
  expect((await raw()).values.name).toBe("Stored");
});

it("keeps the newest draft through failed saves and clears only after confirmed success", async () => {
  await mount(); await edit("Must survive failure");
  jest.mocked(workoutService.updateWorkout).mockResolvedValueOnce({success: false, error: "SQLite failed"});
  await act(async () => { expect((await session.saveWorkout()).success).toBe(false); });
  expect((await raw()).values.name).toBe("Must survive failure");
  const submitted = cloneWorkout(form.getValues());
  jest.mocked(workoutService.updateWorkout).mockResolvedValueOnce({success: true, data: expectedRecoveryCommit(recoveryFixture(), submitted)});
  await act(async () => { expect((await session.saveWorkout()).success).toBe(true); });
  expect((await raw()).state).toBe("cleared");
});

it.each([false, true])("keeps newer edits made during saving, reload failure=%s", async reloadFailed => {
  const base = recoveryFixture(); await mount(base); await edit("Submitted");
  const submitted = cloneWorkout(form.getValues()), pending = deferred();
  jest.mocked(workoutService.updateWorkout).mockReturnValueOnce(pending.promise);
  let save!: Promise<{success: boolean}>;
  await act(async () => { save = session.saveWorkout(); });
  await edit("Newer edit");
  const committed = expectedRecoveryCommit(base, submitted);
  await act(async () => { pending.resolve(reloadFailed ? {success: true, data: null, reloadError: "Read failed"} : {success: true, data: committed}); await save; });
  expect(form.getValues("name")).toBe("Newer edit");
  const record = await raw(); expect(record.state).toBe("draft"); expect(record.values.name).toBe("Newer edit");
  if (reloadFailed) {
    await act(async () => { await session.saveWorkout(); expect(await session.saveForNavigation()).toBe(false); });
    expect(workoutService.updateWorkout).toHaveBeenCalledTimes(1);
    expect(record.submission.committed).toBe(true);
  }
});

it("never resubmits an already-committed draft after restart, even without cleanup", async () => {
  const base = recoveryFixture(), submitted = {...base, name: "Committed before crash"};
  const writer = new WorkoutRecoveryStore(AsyncStorage).acquire("user", "workout")!; await writer.load(); await writer.submit(base, submitted); writer.release();
  jest.mocked(workoutService.getWorkoutById).mockResolvedValue(expectedRecoveryCommit(base, submitted));
  await mount(base);
  expect(form.getValues("name")).toBe("Committed before crash");
  expect(session.hasUnsavedChanges).toBe(false);
  await act(async () => { expect((await session.saveWorkout()).success).toBe(true); });
  expect(workoutService.updateWorkout).not.toHaveBeenCalled(); expect((await raw()).state).toBe("cleared");
});

it("does not let storage read/write failures prevent manual saving", async () => {
  jest.mocked(AsyncStorage.getItem).mockRejectedValueOnce(new Error("Storage read unavailable"));
  await mount(); await edit("Explicit save still works");
  const current = cloneWorkout(form.getValues()); jest.mocked(workoutService.updateWorkout).mockResolvedValueOnce({success: true, data: current});
  await act(async () => { expect((await session.saveWorkout()).success).toBe(true); });
  expect(workoutService.updateWorkout).toHaveBeenCalledTimes(1);
});

it("still commits explicit saves when every recovery write fails", async () => {
  await mount(); await edit("Save despite unavailable storage"); await flush();
  jest.mocked(AsyncStorage.setItem).mockRejectedValue(new Error("Storage unavailable"));
  jest.mocked(workoutService.updateWorkout).mockResolvedValueOnce({success: true, data: cloneWorkout(form.getValues())});
  await act(async () => { expect((await session.saveWorkout()).success).toBe(true); });
  expect(workoutService.updateWorkout).toHaveBeenCalledTimes(1);
  expect(session.hasUnsavedChanges).toBe(false);
});

it("bounds stalled recovery writes while allowing the explicit SQLite save to finish", async () => {
  await mount(); await edit("Submitted despite stalled backup"); await flush();
  const gate = deferred<void>(), original = jest.mocked(AsyncStorage.setItem).getMockImplementation()!;
  jest.mocked(AsyncStorage.setItem).mockImplementationOnce(async (...args) => { await gate.promise; return original(...args); });
  jest.mocked(workoutService.updateWorkout).mockResolvedValueOnce({success: true, data: cloneWorkout(form.getValues())});
  jest.useFakeTimers();
  try {
    let saved!: Promise<{success: boolean}>;
    await act(async () => { saved = session.saveWorkout(); });
    await act(async () => { await jest.advanceTimersByTimeAsync(2250); });
    expect(await saved).toEqual({success: true});
    expect(workoutService.updateWorkout).toHaveBeenCalledTimes(1);
  } finally { gate.resolve(); jest.useRealTimers(); await flush(); }
});

it("retains unsaved values and recovery on an optimistic concurrency conflict", async () => {
  await mount(); await edit("Unsaved conflict edit");
  const conflict = new WorkoutConflictError(); jest.mocked(workoutService.updateWorkout).mockResolvedValueOnce({success: false, error: conflict.message, conflict});
  await act(async () => { await session.saveWorkout(); });
  expect(form.getValues("name")).toBe("Unsaved conflict edit"); expect(session.saveError).toBe(conflict);
  expect((await raw()).values.name).toBe("Unsaved conflict edit");
});

it("keeps the screen and form intact if durable discard fails, then permits retry", async () => {
  await mount(); await edit("Keep until tombstone"); await flush();
  jest.mocked(AsyncStorage.setItem).mockRejectedValueOnce(new Error("Disk full"));
  await act(async () => { expect(await session.discardChanges()).toBe(false); });
  expect(form.getValues("name")).toBe("Keep until tombstone"); expect(session.canLeave()).toBe(false);
  await act(async () => { expect(await session.discardChanges()).toBe(true); });
  expect((await raw()).state).toBe("cleared"); expect(session.canLeave()).toBe(true);
});

it("blocks duplicate editor writes and activates the waiting editor only after release", async () => {
  const base = recoveryFixture(); const first = await mount(base); await edit("First editor"); await flush();
  const second = await mount(base);
  expect(second.root.findAllByType(Probe)).toHaveLength(0);
  await act(async () => { first.unmount(); });
  expect(second.root.findAllByType(Probe)).toHaveLength(1);
  expect(form.getValues("name")).toBe("First editor");
});
