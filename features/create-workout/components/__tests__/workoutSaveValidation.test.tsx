import { headerSave, mockHeaderNavigation } from "@/test-utils/workoutHeader";
jest.mock("@react-navigation/native", () => ({ useNavigation: () => mockHeaderNavigation }));
import React from "react";
import { Alert } from "react-native";
import TestRenderer, { act } from "react-test-renderer";
import { FormProvider, useForm, UseFormReturn } from "react-hook-form";
import { Workout } from "@/types/interfaces/types";
import { CreateWorkoutButton } from "../createWorkoutButton";
import WorkoutSessionSave from "@/features/workout-session/components/WorkoutSessionSave";
import { WorkoutSessionProvider, useWorkoutSession, WorkoutSessionContextType } from "@/context/WorkoutSessionContext";
import { workoutService } from "@/services/workoutService";

jest.mock("react-native", () => ({ Alert: { alert: jest.fn() }, View: "View", Text: "Text", Pressable: "Pressable", ActivityIndicator: "ActivityIndicator", StyleSheet: { create: (value: unknown) => value } }));
jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }));
jest.mock("@/context/colorThemeContext", () => ({ useColorTheme: () => ({ theme: { color: { danger: "red", disabled: "gray", accent: "blue", accentActive: "green" }, spacing: {} } }) }));
jest.mock("@/context/authContext", () => ({ useAuth: () => ({ user: { id: "user" }, sessionKey: "session" }) }));
jest.mock("@/context/workoutContext", () => ({ useWorkout: () => ({ insertWorkout: jest.fn(), reloadWorkout: jest.fn() }) }));
const mockPush = jest.fn();
jest.mock("expo-router", () => ({ useRouter: () => ({ push: mockPush }) }));
jest.mock("@/services/workoutService", () => ({ workoutService: { insertWorkout: jest.fn(), updateWorkout: jest.fn() } }));

const host = (name: string) => name as Parameters<TestRenderer.ReactTestInstance["findByType"]>[0];
function fixture(type: Workout["workoutType"] = "circuit"): Workout {
  return { id: "workout", user_id: "user", name: "Workout", workoutType: type,
    scheduled_datetime: "2030-04-07T17:35:00.000Z", is_completed: 0, cardio_entries: [],
    circuit_rounds: type === "circuit" ? [{ id: "circuit", workout_id: "workout", round_number: 3, rest_after_round: 30 }] : [],
    exercises: type === "circuit" ? [{ id: "instance", workout_id: "workout", exercise_id: "catalog", exercise_name: "Squat", exercise_order: 0,
      circuit_id: "circuit", group_id: "circuit", group_type: "circuit", round_number: 3, validUnits: ["reps"], sets: [] }] : [] };
}
const trees: TestRenderer.ReactTestRenderer[] = [];
async function mount(saved: boolean, workout = fixture()) {
  let form!: UseFormReturn<Workout>;
  let session!: WorkoutSessionContextType;
  function Probe() { session = useWorkoutSession(); return <WorkoutSessionSave />; }
  function Harness() {
    form = useForm<Workout>({ defaultValues: workout });
    return <FormProvider {...form}>{saved ? <WorkoutSessionProvider workout={workout}><Probe /></WorkoutSessionProvider> : <CreateWorkoutButton />}</FormProvider>;
  }
  let tree!: TestRenderer.ReactTestRenderer;
  await act(async () => { tree = TestRenderer.create(<Harness /> as Parameters<typeof TestRenderer.create>[0]); });
  trees.push(tree);
  if (saved) await act(async () => form.setValue("name", "Edited workout"));
  return { tree, get form() { return form; }, get session() { return session; } };
}
const button = headerSave;
const messages = (tree: TestRenderer.ReactTestRenderer) => tree.root.findAllByType(host("Text")).filter(node => node.props.accessibilityRole === "alert").map(node => node.props.children);
const message = (number: number) => `Circuit ${number} has no exercises. Add an exercise or delete the circuit to save your workout.`;
afterEach(() => { act(() => trees.splice(0).forEach(tree => tree.unmount())); jest.clearAllMocks(); });

describe.each([false, true])("save validation (saved workout: %s)", saved => {
  it("disables an empty circuit reactively and enables after refilling or deleting metadata", async () => {
    const { tree, form } = await mount(saved);
    const exercises = form.getValues("exercises");
    expect(button().props.disabled).toBe(false);
    act(() => form.setValue("exercises", []));
    expect(button().props.disabled).toBe(true);
    expect(button().props.accessibilityState.disabled).toBe(true);
    expect(messages(tree)).toEqual([message(1)]);
    expect(button().props.children.props.style.backgroundColor).toBe("gray");
    act(() => form.setValue("exercises", exercises));
    expect(button().props.disabled).toBe(false); expect(messages(tree)).toEqual([]);
    act(() => form.setValue("exercises", []));
    act(() => form.setValue("circuit_rounds", []));
    expect(button().props.disabled).toBe(false); expect(messages(tree)).toEqual([]);
  });

  it("disables metadata-only empty circuits and identifies the empty circuit among multiple circuits", async () => {
    const { tree, form } = await mount(saved);
    act(() => form.setValue("circuit_rounds", [...form.getValues("circuit_rounds"), { id: "second", workout_id: "workout", round_number: 5, rest_after_round: 60 }]));
    expect(button().props.disabled).toBe(true); expect(messages(tree)).toEqual([message(2)]);
    act(() => form.setValue("exercises", [...form.getValues("exercises"), { ...fixture().exercises[0], id: "second-instance", circuit_id: "second", group_id: "second", round_number: 5, exercise_order: 1 }]));
    expect(button().props.disabled).toBe(false);
    act(() => form.setValue("exercises", []));
    expect(messages(tree)).toEqual([message(1), message(2)]);
  });

  it.each(["strength", "cardio", "open"] as const)("keeps valid %s workouts enabled", async type => {
    const { tree } = await mount(saved, fixture(type));
    expect(button().props.disabled).toBe(false); expect(messages(tree)).toEqual([]);
  });

  it("saves once on rapid taps and only navigates home after creation", async () => {
    const mounted = await mount(saved);
    const data = mounted.form.getValues();
    const service = saved ? jest.mocked(workoutService.updateWorkout) : jest.mocked(workoutService.insertWorkout);
    service.mockResolvedValueOnce({ success: true, data });
    const press = button().props.onPress;
    await act(async () => { await Promise.all([press(), press()]); });
    expect(service).toHaveBeenCalledTimes(1);
    expect(button().props.disabled).toBe(true);
    if (saved) {
      expect(mockPush).not.toHaveBeenCalled();
      expect(mounted.session.isUpdateNeeded).toBe(false);
    } else {
      expect(mockPush).toHaveBeenCalledTimes(1);
      expect(mockPush).toHaveBeenCalledWith("/(app)/main/home");
    }
  });

  it("disables during submission and enables again after a failed save", async () => {
    const mounted = await mount(saved);
    let resolve!: (value: { success: boolean; error: string }) => void;
    const service = saved ? jest.mocked(workoutService.updateWorkout) : jest.mocked(workoutService.insertWorkout);
    service.mockReturnValueOnce(new Promise(done => { resolve = done; }));
    let saving!: Promise<unknown>;
    act(() => { saving = button().props.onPress(); });
    expect(mounted.tree.root.findAllByType(host("Pressable"))).toHaveLength(0);
    expect(button().props.accessibilityLabel).toBe("Save workout");
    expect(button().props.disabled).toBe(true);
    act(() => { button().props.onPress(); });
    expect(button().props.accessibilityState.busy).toBe(true);
    await act(async () => { resolve({ success: false, error: "Disk full" }); await saving; });
    expect(service).toHaveBeenCalledTimes(1);
    expect(mockPush).not.toHaveBeenCalled();
    if (saved) expect(mounted.session.saveError?.message).toBe("Disk full");
    expect(button().props.disabled).toBe(false);
    expect(button().props.accessibilityState.busy).toBe(false);
  });

  it("retains handler validation when a previously enabled handler is invoked with an empty circuit", async () => {
    const mounted = await mount(saved);
    const onPress = button().props.onPress;
    act(() => mounted.form.setValue("exercises", []));
    await act(async () => { await onPress(); });
    expect(workoutService.insertWorkout).not.toHaveBeenCalled();
    expect(workoutService.updateWorkout).not.toHaveBeenCalled();
    if (saved) expect(mounted.session.saveError?.message).toContain("empty circuit");
    else expect(Alert.alert).toHaveBeenCalledWith("Empty circuit", expect.stringContaining("empty circuit"));
  });
});

it("keeps the creation name requirement and the saved workout no-change requirement", async () => {
  const created = await mount(false);
  act(() => created.form.setValue("name", " "));
  expect(button().props.disabled).toBe(true);
  const saved = await mount(true);
  await act(async () => {});
  act(() => saved.form.setValue("name", "Workout"));
  expect(button().props.disabled).toBe(true);
});
