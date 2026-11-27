import React from "react";
import TestRenderer, { act } from "react-test-renderer";
import { Keyboard } from "react-native";
import { FormProvider, useForm, UseFormReturn } from "react-hook-form";
import { WorkoutSessionProvider, useWorkoutSession, WorkoutSessionContextType } from "../WorkoutSessionContext";
import { useWorkoutLeaveGuard } from "@/hooks/useWorkoutLeaveGuard";
import { closeModalOnBack } from "@/features/create-workout/utils/modalBack";
import { workoutService } from "@/services/workoutService";
import { Workout } from "@/types/interfaces/types";
import { WorkoutConflictError } from "@/utils/workoutBaseline";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { workoutRecoveryStore, recoveryKey } from "@/services/workoutRecovery";

const mockAuth = { user: { id: "user" }, sessionKey: 0 };
const mockDispatch = jest.fn();
const mockNavigation = { dispatch: mockDispatch };
const mockInsert = jest.fn();
let mockPrevent = false;
let mockBlocked: (event: { data: { action: any } }) => void;
jest.mock("@react-navigation/native", () => ({ useNavigation: () => mockNavigation,
  usePreventRemove: (prevent: boolean, callback: typeof mockBlocked) => { mockPrevent = prevent; mockBlocked = callback; },
}));
jest.mock("react-native", () => ({ View: "View", Text: "Text", Pressable: "Pressable", Alert: { alert: jest.fn() },
  Platform: { OS: "android" }, Keyboard: { dismiss: jest.fn(), isVisible: jest.fn(() => false) },
}));
jest.mock("@/context/authContext", () => ({ useAuth: () => mockAuth }));
jest.mock("@/context/workoutContext", () => ({ useWorkout: () => ({ insertWorkout: mockInsert, reportCommittedReloadFailure: jest.fn() }) }));
jest.mock("@/services/workoutService", () => ({ workoutService: { updateWorkout: jest.fn(), getWorkoutById: jest.fn() } }));

const fixture = (id = "workout"): Workout => ({ id, user_id: "user", name: "Original", workoutType: "strength",
  scheduled_datetime: "2030-01-01T12:00:00.000Z", is_completed: 0, exercises: [], circuit_rounds: [], cardio_entries: [] });
let form: UseFormReturn<Workout>;
let session: WorkoutSessionContextType;
let leaveError: string | null;
let guard: ReturnType<typeof useWorkoutLeaveGuard>;
const mockDialogOpened = jest.fn();
let tree: TestRenderer.ReactTestRenderer;
function Probe() {
  session = useWorkoutSession();
  guard = useWorkoutLeaveGuard(form.getValues("id"), form.getValues("user_id"), session);
  leaveError = guard.leaveError;
  React.useEffect(() => { if (guard.modalProps.visible) mockDialogOpened(); }, [guard.modalProps.visible]);
  return null;
}
function Harness({ workout = fixture() }: { workout?: Workout }) {
  form = useForm<Workout>({ defaultValues: workout });
  return <FormProvider {...form}><WorkoutSessionProvider workout={workout}><Probe /></WorkoutSessionProvider></FormProvider>;
}
const flush = async () => { for (let i = 0; i < 15; i++) await Promise.resolve(); };
async function mount(workout = fixture()) { await act(async () => { tree = TestRenderer.create(<Harness workout={workout} /> as any); }); }
async function edit(name = "Edited") { await act(async () => form.setValue("name", name)); }
function attempt(action: any = { type: "GO_BACK" }) {
  act(() => { if (mockPrevent) mockBlocked({ data: { action } }); else mockDispatch(action); });
  return action;
}
const buttons = () => [
  { text: "Save Changes", onPress: guard.modalProps.onSave },
  { text: "Continue Editing", onPress: guard.modalProps.onContinueEditing },
  { text: "Discard Changes", onPress: guard.modalProps.onDiscard },
];
async function choose(text: string) {
  await act(async () => { buttons().find(button => button.text === text)!.onPress!(); await flush(); });
}
function deferred() {
  let resolve!: (value: any) => void;
  const promise = new Promise<any>(yes => { resolve = yes; }); return { promise, resolve };
}
beforeEach(() => {
  jest.clearAllMocks(); mockAuth.user = { id: "user" }; mockAuth.sessionKey = 0;
  jest.mocked(Keyboard.isVisible).mockReturnValue(false);
});
afterEach(async () => { await act(async () => tree?.unmount()); });

it("allows clean navigation without a dialog or persistence", async () => {
  await mount(); const action = attempt();
  expect(mockDialogOpened).not.toHaveBeenCalled(); expect(mockDispatch).toHaveBeenCalledWith(action);
  expect(workoutService.updateWorkout).not.toHaveBeenCalled();
});

it.each(["GO_BACK", "POP", "RESET"])("protects dirty route removal by %s and keeps Continue Editing on screen", async type => {
  await mount(); await edit(); attempt({ type });
  expect(mockDispatch).not.toHaveBeenCalled();
  expect(buttons().map(button => button.text)).toEqual(["Save Changes", "Continue Editing", "Discard Changes"]);
  await choose("Continue Editing");
  expect(form.getValues("name")).toBe("Edited"); expect(session.hasUnsavedChanges).toBe(true);
  expect(mockDispatch).not.toHaveBeenCalled(); expect(workoutService.updateWorkout).not.toHaveBeenCalled();
});

it("discards only this session and replays the exact original action", async () => {
  await mount(); await edit(); const action = { type: "RESET", payload: { index: 0, routes: [{ name: "main" }] }, [Symbol("visited")]: new Set(["workout"]) };
  attempt(action); await choose("Discard Changes");
  expect(form.getValues()).toEqual(fixture()); expect(session.hasUnsavedChanges).toBe(false);
  expect(mockDispatch.mock.calls[0][0]).toBe(action);
  expect(guard.modalProps.visible).toBe(false);
  expect(workoutService.updateWorkout).not.toHaveBeenCalled(); expect(mockInsert).not.toHaveBeenCalled();
});

it("keeps Continue Editing recovery and refuses to navigate after failed durable discard", async () => {
  await mount(); await edit("Keep until discard succeeds"); await workoutRecoveryStore.idle();
  attempt(); await choose("Continue Editing");
  expect(JSON.parse((await AsyncStorage.getItem(recoveryKey("user", "workout")))!).values.name).toBe("Keep until discard succeeds");
  jest.mocked(AsyncStorage.setItem).mockRejectedValueOnce(new Error("Disk full"));
  attempt(); await choose("Discard Changes");
  expect(mockDispatch).not.toHaveBeenCalled(); expect(form.getValues("name")).toBe("Keep until discard succeeds");
  expect(session.saveError?.message).toContain("try Discard Changes again");
  attempt(); await choose("Discard Changes");
  expect(mockDispatch).toHaveBeenCalledTimes(1);
  expect(JSON.parse((await AsyncStorage.getItem(recoveryKey("user", "workout")))!).state).toBe("cleared");
});

it("saves successfully before replay and doesn't prompt after a successful manual save", async () => {
  await mount(); await edit(); const saved = JSON.parse(JSON.stringify(form.getValues()));
  jest.mocked(workoutService.updateWorkout).mockResolvedValue({ success: true, data: saved });
  const action = attempt(); await choose("Save Changes");
  expect(workoutService.updateWorkout).toHaveBeenCalledTimes(1); expect(mockDispatch).toHaveBeenCalledWith(action);
  expect(session.hasUnsavedChanges).toBe(false);
  mockDialogOpened.mockClear(); attempt(); expect(mockDialogOpened).not.toHaveBeenCalled();
});

it("retries a failed Back save with the same edit and navigates only after the retry commits", async () => {
  await mount();
  await edit();
  const saved = JSON.parse(JSON.stringify(form.getValues()));
  jest.mocked(workoutService.updateWorkout)
    .mockResolvedValueOnce({success: false, error: "Write rejected"})
    .mockResolvedValueOnce({success: true, data: saved});

  attempt();
  await choose("Save Changes");
  expect(mockDispatch).not.toHaveBeenCalled();
  expect(form.getValues("name")).toBe("Edited");
  expect(session.saveError?.message).toBe("Write rejected");

  const retryAction = attempt();
  await choose("Save Changes");
  expect(workoutService.updateWorkout).toHaveBeenCalledTimes(2);
  expect(mockDispatch.mock.calls).toEqual([[retryAction]]);
  expect(session.hasUnsavedChanges).toBe(false);
});

it("does not permit another save or discard while Back discard is becoming durable", async () => {
  await mount();
  await edit();
  await workoutRecoveryStore.idle();
  const gate = deferred();
  const persist = jest.mocked(AsyncStorage.setItem).getMockImplementation()!;
  jest.mocked(AsyncStorage.setItem).mockImplementationOnce(async (key, value) => {
    await gate.promise;
    await persist(key, value);
  });

  const action = attempt();
  await choose("Discard Changes");
  expect(session.isSaving).toBe(true);
  expect(mockDispatch).not.toHaveBeenCalled();
  await act(async () => {
    expect(await session.saveWorkout()).toEqual({success: false});
    expect(await session.discardChanges()).toBe(false);
  });
  expect(workoutService.updateWorkout).not.toHaveBeenCalled();

  await act(async () => { gate.resolve(undefined); await flush(); });
  expect(mockDispatch.mock.calls).toEqual([[action]]);
  expect(JSON.parse((await AsyncStorage.getItem(recoveryKey("user", "workout")))!).state).toBe("cleared");
});

it("retains edits and stays after a failed save", async () => {
  await mount(); await edit();
  jest.mocked(workoutService.updateWorkout).mockResolvedValue({ success: false, error: "SQLite failure" });
  attempt(); await choose("Save Changes");
  expect(mockDispatch).not.toHaveBeenCalled(); expect(form.getValues("name")).toBe("Edited");
  expect(session.saveError?.message).toBe("SQLite failure"); expect(leaveError).toBeTruthy();
});

it("passes the original baseline and retains all edits and navigation protection on conflict", async () => {
  const baseline = fixture();
  await mount(baseline);
  await edit("My unsaved edit");
  const conflict = new WorkoutConflictError();
  jest.mocked(workoutService.updateWorkout).mockResolvedValue({ success: false, error: conflict.message, conflict });
  attempt(); await choose("Save Changes");
  expect(workoutService.updateWorkout).toHaveBeenCalledTimes(1);
  expect(jest.mocked(workoutService.updateWorkout).mock.calls[0][3]).toEqual(baseline);
  expect(form.getValues("name")).toBe("My unsaved edit");
  expect(session.saveError).toBe(conflict);
  expect(session.hasUnsavedChanges).toBe(true);
  expect(mockPrevent).toBe(true);
  expect(mockDispatch).not.toHaveBeenCalled();
  expect(mockInsert).not.toHaveBeenCalled();
  expect(workoutService.getWorkoutById).not.toHaveBeenCalled();
  await act(async () => { tree.update(<Harness workout={{ ...baseline, name: "External edit" }} />); });
  expect(form.getValues("name")).toBe("My unsaved edit");
  expect(workoutService.updateWorkout).toHaveBeenCalledTimes(1);
});

it("doesn't navigate or write when validation fails", async () => {
  await mount();
  await act(async () => form.setValue("circuit_rounds", [{ id: "empty", workout_id: "workout", round_number: 3, rest_after_round: 30 }]));
  attempt(); await choose("Save Changes");
  expect(mockDispatch).not.toHaveBeenCalled(); expect(workoutService.updateWorkout).not.toHaveBeenCalled();
  expect(form.getValues("circuit_rounds")).toHaveLength(1);
});

it("allows a confirmed commit with reload failure when no later edits exist", async () => {
  await mount(); await edit();
  jest.mocked(workoutService.updateWorkout).mockResolvedValue({ success: true, data: null, reloadError: "Reload failed" });
  const action = attempt(); await choose("Save Changes");
  expect(mockDispatch).toHaveBeenCalledWith(action); expect(session.hasUnsavedChanges).toBe(false);
  expect(workoutService.updateWorkout).toHaveBeenCalledTimes(1);
});

it.each([false, true])("retains edits made during saving (reload failed=%s)", async reloadFailed => {
  await mount(); await edit("Submitted"); const submitted = JSON.parse(JSON.stringify(form.getValues()));
  const pending = deferred(); jest.mocked(workoutService.updateWorkout).mockReturnValue(pending.promise);
  attempt(); await choose("Save Changes"); await edit("Newer edit");
  await act(async () => { pending.resolve(reloadFailed ? { success: true, data: null, reloadError: "Reload failed" } : { success: true, data: submitted }); await flush(); });
  expect(mockDispatch).not.toHaveBeenCalled(); expect(form.getValues("name")).toBe("Newer edit");
  expect(session.hasUnsavedChanges).toBe(true); expect(leaveError).toBeTruthy();
  if (reloadFailed) {
    expect(session.isUpdateNeeded).toBe(false);
    attempt(); await choose("Save Changes");
    expect(workoutService.updateWorkout).toHaveBeenCalledTimes(1);
    expect(mockDispatch).not.toHaveBeenCalled();
    attempt(); await choose("Discard Changes");
    expect(form.getValues("name")).toBe("Submitted"); expect(mockDispatch).toHaveBeenCalledTimes(1);
  }
});

it("ignores duplicate Back presses and duplicate Save/Discard callbacks", async () => {
  await mount(); await edit(); const pending = deferred();
  jest.mocked(workoutService.updateWorkout).mockReturnValue(pending.promise);
  const action = attempt(); const originalButtons = buttons(); attempt({ type: "POP" });
  expect(mockDialogOpened).toHaveBeenCalledTimes(1);
  await act(async () => {
    originalButtons[0].onPress!(); originalButtons[0].onPress!(); originalButtons[2].onPress!(); await flush();
  });
  expect(guard.modalProps.visible).toBe(true);
  expect(guard.modalProps.busy).toBe("save");
  await act(async () => { guard.modalProps.onContinueEditing(); });
  expect(guard.modalProps.visible).toBe(true);
  attempt(); expect(workoutService.updateWorkout).toHaveBeenCalledTimes(1);
  const saved = JSON.parse(JSON.stringify(form.getValues()));
  await act(async () => { pending.resolve({ success: true, data: saved }); await flush(); });
  expect(mockDispatch).toHaveBeenCalledTimes(1); expect(mockDispatch.mock.calls[0][0]).toBe(action);
  expect(guard.modalProps.visible).toBe(false);
});

it("waits for an already running save instead of showing a second dialog", async () => {
  await mount(); await edit(); const submitted = JSON.parse(JSON.stringify(form.getValues()));
  const pending = deferred(); jest.mocked(workoutService.updateWorkout).mockReturnValue(pending.promise);
  let saving!: Promise<{ success: boolean }>;
  await act(async () => { saving = session.saveWorkout(); });
  const action = attempt(); expect(mockDialogOpened).not.toHaveBeenCalled();
  await act(async () => { pending.resolve({ success: true, data: submitted }); await saving; await flush(); });
  expect(mockDispatch).toHaveBeenCalledWith(action);
});

it.each(["account", "same-account session", "workout", "unmount"])("rejects stale async navigation after %s changes", async kind => {
  await mount(); await edit(); const pending = deferred();
  jest.mocked(workoutService.updateWorkout).mockReturnValue(pending.promise);
  attempt(); await choose("Save Changes"); const submitted = JSON.parse(JSON.stringify(form.getValues()));
  await act(async () => {
    if (kind === "account") { mockAuth.user = { id: "other" }; mockAuth.sessionKey++; }
    if (kind === "same-account session") mockAuth.sessionKey++;
    if (kind === "unmount") tree.unmount();
    else tree.update(<Harness workout={kind === "workout" ? fixture("other-workout") : fixture()} /> as any);
  });
  await act(async () => { pending.resolve({ success: true, data: submitted }); await flush(); });
  expect(mockDispatch).not.toHaveBeenCalled(); expect(mockInsert).not.toHaveBeenCalled();
});

it("ignores dialog callbacks from an obsolete account", async () => {
  await mount(); await edit(); attempt(); const old = buttons();
  mockAuth.user = { id: "other" }; mockAuth.sessionKey++;
  await act(async () => tree.update(<Harness /> as any));
  await act(async () => { old[0].onPress!(); old[2].onPress!(); await flush(); });
  expect(mockDispatch).not.toHaveBeenCalled(); expect(workoutService.updateWorkout).not.toHaveBeenCalled();
  expect(form.getValues("name")).toBe("Edited");
});

it("preserves keyboard-first Back and doesn't treat a nested modal close as route navigation", async () => {
  await mount(); await edit(); jest.mocked(Keyboard.isVisible).mockReturnValue(true);
  attempt(); expect(Keyboard.dismiss).toHaveBeenCalled(); expect(mockDialogOpened).not.toHaveBeenCalled();
  const closePicker = jest.fn(); closeModalOnBack(closePicker);
  expect(closePicker).not.toHaveBeenCalled();
  jest.mocked(Keyboard.isVisible).mockReturnValue(false); closeModalOnBack(closePicker);
  expect(closePicker).toHaveBeenCalledTimes(1); expect(mockDialogOpened).not.toHaveBeenCalled();
  expect(form.getValues("name")).toBe("Edited");
  attempt(); expect(mockDialogOpened).toHaveBeenCalledTimes(1);
});

it("does not reset another mounted workout session when discarding", async () => {
  let otherForm!: UseFormReturn<Workout>;
  let otherSession!: WorkoutSessionContextType;
  function OtherProbe() { otherSession = useWorkoutSession(); return null; }
  function Other() {
    otherForm = useForm<Workout>({ defaultValues: fixture("second") });
    return <FormProvider {...otherForm}><WorkoutSessionProvider workout={fixture("second")}><OtherProbe /></WorkoutSessionProvider></FormProvider>;
  }
  await act(async () => { tree = TestRenderer.create(<><Harness /><Other /></> as any); });
  await edit(); await act(async () => otherForm.setValue("name", "Other unsaved edits"));
  attempt(); await choose("Discard Changes");
  expect(form.getValues("name")).toBe("Original");
  expect(otherForm.getValues("name")).toBe("Other unsaved edits");
  expect(otherSession.hasUnsavedChanges).toBe(true);
});

it("ignores repeated Discard and stale dialog actions after one resolution", async () => {
  await mount(); await edit(); attempt(); const old = buttons();
  await act(async () => { old[2].onPress!(); old[2].onPress!(); old[0].onPress!(); old[1].onPress!(); await flush(); });
  expect(mockDispatch).toHaveBeenCalledTimes(1);
  expect(workoutService.updateWorkout).not.toHaveBeenCalled();
  expect(form.getValues("name")).toBe("Original");
});

it("leaves a form that became verified clean without writing again", async () => {
  await mount(); await edit(); attempt();
  await edit("Original"); await choose("Save Changes");
  expect(mockDispatch).toHaveBeenCalledTimes(1);
  expect(workoutService.updateWorkout).not.toHaveBeenCalled();
});

it("does not prompt after an already completed manual save", async () => {
  await mount(); await edit();
  const submitted = JSON.parse(JSON.stringify(form.getValues()));
  jest.mocked(workoutService.updateWorkout).mockResolvedValue({ success: true, data: submitted });
  await act(async () => { await session.saveWorkout(); });
  attempt();
  expect(mockDialogOpened).not.toHaveBeenCalled();
  expect(mockDispatch).toHaveBeenCalledTimes(1);
});
