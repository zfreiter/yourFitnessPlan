import React from "react";
import TestRenderer, { act } from "react-test-renderer";
import { Keyboard } from "react-native";
import { FormProvider, useFieldArray, useForm, UseFormReturn } from "react-hook-form";
import { AddExerciseModal } from "../addExerciseModal";
import { AddCircuitModal } from "../addCircuitModal";
import { AddExerciseForm, CreateCircuitForm, CreateWorkoutForm } from "@/types/interfaces/types";

let mockStrengthDraft: UseFormReturn<AddExerciseForm>;
jest.mock("react-native", () => ({
  View: "View", Text: "Text", Pressable: "Pressable", TextInput: "TextInput", ScrollView: "ScrollView",
  KeyboardAvoidingView: "KeyboardAvoidingView", Platform: { OS: "android" },
  Keyboard: { dismiss: jest.fn(), isVisible: jest.fn(() => false) },
  StyleSheet: { create: (styles: unknown) => styles },
  Modal: ({ children, ...props }: any) => require("react").createElement("Modal", props, props.visible ? children : null),
  FlatList: (props: any) => require("react").createElement("FlatList", props,
    props.data.map((item: any, index: number) => require("react").createElement(require("react").Fragment,
      { key: item.id }, props.renderItem({ item, index })))),
}));
jest.mock("react-native-safe-area-context", () => ({ SafeAreaView: "SafeAreaView" }));
jest.mock("@expo/vector-icons/Ionicons", () => "Ionicons");
jest.mock("@expo/vector-icons/MaterialIcons", () => "MaterialIcons");
jest.mock("expo-crypto", () => { let id = 0; return { randomUUID: () => `id-${++id}` }; });
jest.mock("@/context/colorThemeContext", () => ({ useColorTheme: () => ({ theme: { color: {}, spacing: {} } }) }));
jest.mock("@/context/workoutContext", () => ({ useWorkout: () => ({ exercises: [
  { id: "squat", name: "Squat", validUnits: ["reps"], equipment: [], musclesTargeted: [] },
  { id: "press", name: "Press", validUnits: ["reps"], equipment: [], musclesTargeted: [] },
  { id: "row", name: "Row", validUnits: ["reps"], equipment: [], musclesTargeted: [] },
] }) }));
jest.mock("../addExerciseModal/setBuilder", () => ({ SetBuilder: () => {
  mockStrengthDraft = require("react-hook-form").useFormContext(); return null;
} }));
jest.mock("../addExerciseModal/EntryMethodSelector", () => ({ EntryMethodSelector: () => null }));
jest.mock("../addCircuitModal/circuitSettings", () => ({ CircuitSettings: () => null }));
jest.mock("../addCircuitModal/exerciseSetFields", () => ({ ExerciseSetFields: () => null }));
jest.mock("../addCircuitModal/notes", () => ({ Notes: () => null }));

type Kind = "regular" | "superset" | "compound_set" | "circuit";
const host = (name: string) => name as Parameters<TestRenderer.ReactTestInstance["findByType"]>[0];
let tree: TestRenderer.ReactTestRenderer;
let workout: UseFormReturn<CreateWorkoutForm>;
let circuit: UseFormReturn<CreateCircuitForm>;
const visibleModals = () => tree.root.findAllByType(host("Modal")).filter(node => node.props.visible);
const top = () => visibleModals().slice(-1)[0];
function press(scope: TestRenderer.ReactTestInstance, label: string) {
  const button = scope.findAllByType(host("Pressable")).find(node =>
    node.findAllByType(host("Text")).some(text => text.props.children === label))!;
  expect(button).toBeDefined(); act(() => button.props.onPress());
}
function mount(kind: Kind, editing: boolean) {
  function Harness() {
    workout = useForm<CreateWorkoutForm>({ defaultValues: {
      id: "workout", name: "Unsaved name edit", description: "Unsaved description", exercises: editing ? [{
        id: "existing", workout_id: "workout", exercise_id: "squat", exercise_name: "Existing squat", exercise_order: 0,
        validUnits: ["reps"], sets: [{ id: "saved-set", workout_exercise_id: "existing", reps: 17, is_warmup: 1, is_max: 0, set_order: 1 }],
      }] : [], circuit_rounds: [],
    } });
    circuit = useForm<CreateCircuitForm>({ defaultValues: { rounds: 3, restAfterRound: 30, notes: "Draft circuit", exercises: [] } });
    const { append } = useFieldArray({ control: workout.control, name: "exercises" });
    return <FormProvider {...workout}>{kind === "circuit"
      ? <AddCircuitModal control={circuit.control} reset={circuit.reset} getCircuitValues={circuit.getValues} appendExercise={append} />
      : <AddExerciseModal WorkoutControl={workout.control} appendExercise={append} />}</FormProvider>;
  }
  act(() => { tree = TestRenderer.create(<Harness /> as any); });
  press(tree.root, kind === "circuit" ? "+ Circuit" : "+ Exercise");
  if (kind !== "circuit" && kind !== "regular") press(top(), kind);
}
const openPicker = (kind: Kind) => press(top(), kind === "circuit" ? "Exercise(s)" : "Choose Exercise");
function confirmPicker() {
  const buttons = top().findAllByType(host("Pressable"));
  const confirm = buttons[buttons.length - 1];
  expect(confirm.props.disabled).toBe(false); act(() => confirm.props.onPress());
}
beforeEach(() => { jest.mocked(Keyboard.isVisible).mockReturnValue(false); });
afterEach(() => { act(() => tree?.unmount()); jest.clearAllMocks(); });

describe.each(["regular", "superset", "compound_set", "circuit"] as const)("%s nested modal Back", kind => {
  it.each([false, true])("closes only the top modal and retains confirmed selections and workout edits (editing=%s)", editing => {
    mount(kind, editing);
    const originalWorkout = JSON.parse(JSON.stringify(workout.getValues()));
    openPicker(kind);
    press(top(), "Squat");
    if (kind !== "regular") press(top(), "Press");
    confirmPicker();
    expect(visibleModals()).toHaveLength(1);
    const draft = kind === "circuit" ? circuit : mockStrengthDraft;
    const confirmed = JSON.parse(JSON.stringify(draft.getValues()));
    expect(confirmed.exercises).toHaveLength(kind === "regular" ? 1 : 2);

    openPicker(kind);
    expect(visibleModals()).toHaveLength(2);
    press(top(), "Row"); // Unconfirmed changes in the new library visit.
    const input = top().findByType(host("TextInput"));
    act(() => input.props.onChangeText("row"));
    jest.mocked(Keyboard.isVisible).mockReturnValue(true);
    act(() => top().props.onRequestClose());
    expect(visibleModals()).toHaveLength(2);
    expect(top().findByType(host("TextInput")).props.value).toBe("row");
    expect(draft.getValues()).toEqual(confirmed);
    jest.mocked(Keyboard.isVisible).mockReturnValue(false);
    act(() => top().props.onRequestClose());
    expect(visibleModals()).toHaveLength(1);
    expect(draft.getValues()).toEqual(confirmed);
    expect(workout.getValues()).toEqual(originalWorkout);

    // A fresh picker visit must not retain the canceled Row selection.
    openPicker(kind);
    const buttons = top().findAllByType(host("Pressable"));
    expect(buttons[buttons.length - 1].props.disabled).toBe(true);
    act(() => top().props.onRequestClose());

    // Back from the outer draft also dismisses its keyboard before any reset.
    jest.mocked(Keyboard.isVisible).mockReturnValue(true);
    jest.mocked(Keyboard.dismiss).mockClear();
    act(() => top().props.onRequestClose());
    expect(Keyboard.dismiss).toHaveBeenCalledTimes(1);
    expect(visibleModals()).toHaveLength(1);
    expect(draft.getValues()).toEqual(confirmed);
    jest.mocked(Keyboard.isVisible).mockReturnValue(false);
    act(() => top().props.onRequestClose());
    expect(visibleModals()).toHaveLength(0);
    expect(workout.getValues()).toEqual(originalWorkout);
  });
});
