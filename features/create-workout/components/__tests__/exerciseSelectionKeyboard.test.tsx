import React from "react";
import TestRenderer, { act } from "react-test-renderer";
import { Keyboard } from "react-native";
import { FormProvider, useFieldArray, useForm } from "react-hook-form";
import { ExerciseLibraryModal } from "../addExerciseModal/exerciseLibraryModal";
import { CircuitExercisePicker } from "../addCircuitModal/circuitExercisePicker";
import { AddExerciseForm } from "@/types/interfaces/types";

jest.mock("react-native", () => ({
  View: "View", Text: "Text", TextInput: "TextInput", Pressable: "Pressable", ScrollView: "ScrollView",
  Keyboard: { dismiss: jest.fn(), isVisible: jest.fn(() => false) }, Platform: { OS: "android" }, StyleSheet: { create: (styles: unknown) => styles },
  Modal: ({ children, ...props }: any) => require("react").createElement("Modal", props, props.visible ? children : null),
  FlatList: (props: any) => require("react").createElement("FlatList", props,
    props.data.map((item: any, index: number) => require("react").createElement(require("react").Fragment,
      { key: item.id }, props.renderItem({ item, index })))),
}));
jest.mock("react-native-safe-area-context", () => ({ SafeAreaView: "SafeAreaView" }));
jest.mock("@expo/vector-icons/Ionicons", () => "Ionicons");
jest.mock("expo-crypto", () => { let id = 0; return { randomUUID: () => `new-${++id}` }; });
jest.mock("@/context/colorThemeContext", () => ({ useColorTheme: () => ({ theme: { color: {}, spacing: {} } }) }));
jest.mock("@/context/workoutContext", () => ({ useWorkout: () => ({ exercises: [
  { id: "squat", name: "Squat", validUnits: ["reps"], equipment: ["barbell"], musclesTargeted: ["quadriceps"] },
  { id: "press", name: "Press", validUnits: ["reps"], equipment: ["barbell"], musclesTargeted: ["pectoralis major"] },
  { id: "row", name: "Row", validUnits: ["reps"], equipment: ["dumbbell"], musclesTargeted: ["latissimus dorsi"] },
] }) }));

type Kind = "strength" | "circuit";
const host = (name: string) => name as Parameters<TestRenderer.ReactTestInstance["findByType"]>[0];
let tree: TestRenderer.ReactTestRenderer;
const changed = jest.fn();
function mount(kind: Kind, style = "superset", exerciseCount = 0) {
  function Harness() {
    const form = useForm<AddExerciseForm>({ defaultValues: { exercises: [] } });
    const array = useFieldArray({ control: form.control, name: "exercises" });
    return <FormProvider {...form}>{kind === "strength"
      ? <ExerciseLibraryModal workoutId="workout" exerciseCount={exerciseCount} selectedLoggingStyle={style}
          replace={value => { changed(value); array.replace(value); }} />
      : <CircuitExercisePicker workoutId="workout" roundNumber={3} exerciseCount={exerciseCount} append={changed} />}</FormProvider>;
  }
  act(() => { tree = TestRenderer.create(<Harness /> as any); });
  press(kind === "strength" ? "Choose Exercise" : "Exercise(s)");
}
function press(label: string) {
  const button = tree.root.findAllByType(host("Pressable")).find(node =>
    node.findAllByType(host("Text")).some(text => text.props.children === label));
  expect(button).toBeDefined(); act(() => button!.props.onPress());
}
const modal = () => tree.root.findByType(host("Modal"));
const list = () => tree.root.findByType(host("FlatList"));
const search = () => tree.root.findByType(host("TextInput"));
const query = (value: string) => act(() => search().props.onChangeText(value));
function confirm() {
  const buttons = tree.root.findAllByType(host("Pressable"));
  const button = buttons[buttons.length - 1];
  expect(button.props.disabled).toBe(false);
  act(() => button.props.onPress());
}
afterEach(() => { act(() => tree?.unmount()); jest.clearAllMocks(); });
beforeEach(() => { jest.mocked(Keyboard.isVisible).mockReturnValue(false); });

describe.each(["strength", "circuit"] as const)("%s search keyboard", kind => {
  it("dismisses the keyboard on Back without closing or changing selection, then closes on the next Back", () => {
    mount(kind); query("squat"); press("Squat");
    query("press");
    jest.mocked(Keyboard.isVisible).mockReturnValue(true);
    jest.mocked(Keyboard.dismiss).mockClear();
    act(() => modal().props.onRequestClose());
    expect(Keyboard.dismiss).toHaveBeenCalledTimes(1);
    expect(modal().props.visible).toBe(true);
    expect(search().props.value).toBe("press");
    expect(changed).not.toHaveBeenCalled();
    jest.mocked(Keyboard.isVisible).mockReturnValue(false);
    act(() => modal().props.onRequestClose());
    expect(modal().props.visible).toBe(false);
    expect(changed).not.toHaveBeenCalled();
    press(kind === "strength" ? "Choose Exercise" : "Exercise(s)");
    const buttons = tree.root.findAllByType(host("Pressable"));
    expect(buttons[buttons.length - 1].props.disabled).toBe(true);
  });
  it.each([0, 5])("dismisses on selection and preserves multiple selections (existing exercises: %i)", count => {
    mount(kind, "superset", count);
    query("squat");
    expect(list().props.data.map((item: any) => item.id)).toEqual(["squat"]);
    expect(Keyboard.dismiss).not.toHaveBeenCalled();
    press("Squat"); expect(Keyboard.dismiss).toHaveBeenCalledTimes(1);
    expect(search().props.value).toBe("squat");
    query("press"); press("Press");
    expect(Keyboard.dismiss).toHaveBeenCalledTimes(2);
    expect(search().props.value).toBe("press");
    jest.mocked(Keyboard.dismiss).mockClear();
    confirm();
    expect(Keyboard.dismiss).toHaveBeenCalled();
    const firstDismiss = jest.mocked(Keyboard.dismiss).mock.invocationCallOrder[0];
    expect(firstDismiss).toBeLessThan(changed.mock.invocationCallOrder[0]);
    const selected = kind === "strength" ? changed.mock.calls[0][0] : changed.mock.calls.map(call => call[0]);
    expect(selected.map((item: any) => item.exercise_id)).toEqual(["squat", "press"]);
    expect(selected.map((item: any) => item.exercise_order)).toEqual([count, count + 1]);
    expect(modal().props.visible).toBe(false);
  });

  it.each(["close", "Android back"])("dismisses on %s and preserves existing reset-on-close behavior", method => {
    mount(kind); query("squat"); press("Squat");
    jest.mocked(Keyboard.dismiss).mockClear();
    if (method === "Android back") act(() => modal().props.onRequestClose());
    else {
      const headerClose = tree.root.findAllByType(host("Pressable")).find(button =>
        button.findAllByType(host("Ionicons")).some(icon => icon.props.name === "close" && icon.props.size === 24))!;
      act(() => headerClose.props.onPress());
    }
    expect(Keyboard.dismiss).toHaveBeenCalled();
    expect(modal().props.visible).toBe(false);
    press(kind === "strength" ? "Choose Exercise" : "Exercise(s)");
    expect(search().props.value).toBe("");
    expect(list().props.data).toHaveLength(3);
    const buttons = tree.root.findAllByType(host("Pressable"));
    expect(buttons[buttons.length - 1].props.disabled).toBe(true);
  });

  it("keeps result taps and filters usable without clearing search on dismissal", () => {
    mount(kind); query("s");
    expect(list().props.keyboardShouldPersistTaps).toBe("handled");
    const filterButton = tree.root.findAllByType(host("Pressable")).find(button =>
      button.findAllByType(host("Ionicons")).some(icon => icon.props.name === "options"))!;
    act(() => filterButton.props.onPress());
    for (const scroll of tree.root.findAllByType(host("ScrollView"))) expect(scroll.props.keyboardShouldPersistTaps).toBe("handled");
    press("barbell");
    expect(Keyboard.dismiss).not.toHaveBeenCalled();
    press("Squat");
    expect(Keyboard.dismiss).toHaveBeenCalledTimes(1);
    expect(search().props.value).toBe("s");
    expect(list().props.data.map((item: any) => item.id)).toEqual(["squat", "press"]);
  });

  it("dismisses when an open picker unmounts during navigation", () => {
    mount(kind); query("squat");
    act(() => tree.unmount());
    expect(Keyboard.dismiss).toHaveBeenCalledTimes(1);
  });
});

it.each(["regular", "superset", "compound_set"])("preserves %s selection limits and toggle behavior", style => {
  mount("strength", style);
  press("Squat"); press("Press");
  if (style !== "regular") { press("Squat"); press("Squat"); }
  confirm();
  const ids = changed.mock.calls[0][0].map((item: any) => item.exercise_id);
  expect(ids).toEqual(style === "regular" ? ["press"] : ["press", "squat"]);
});
