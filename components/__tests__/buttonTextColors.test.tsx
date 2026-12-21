import { headerSave, mockHeaderNavigation } from "@/test-utils/workoutHeader";
jest.mock("@react-navigation/native", () => ({ useNavigation: () => mockHeaderNavigation }));
import React from "react";
import TestRenderer, { act } from "react-test-renderer";
import { FormProvider, useForm, UseFormReturn } from "react-hook-form";
import { tokens } from "@/utils/colorTheme";
import { AppButton } from "../button";
import { IconButton } from "../ui/iconButton";
import { CreateWorkoutButton } from "@/features/create-workout/components/createWorkoutButton";
import { AddCardioButton } from "@/features/create-workout/components/addCardioModal/addCardioButton";
import { LoggingStyleSelector } from "@/features/create-workout/components/addExerciseModal/loggingStyleSelector";
import { CreateWorkoutForm } from "@/types/interfaces/types";
import { AddExerciseButton } from "@/features/create-workout/components/addExerciseModal/addExerciseButton";
import { AddCircuitButton } from "@/features/create-workout/components/addCircuitModal/addCircuitButton";
import WorkoutDetails from "@/app/(app)/[workoutId]";

let mockMode: "light" | "dark" = "light";
let mockOpenMenu: () => void;
jest.mock("@/context/colorThemeContext", () => ({ useColorTheme: () => {
  const { tokens } = require("@/utils/colorTheme");
  return { theme: { color: tokens[mockMode], spacing: tokens.spacing, fonts: tokens.fonts } };
} }));
jest.mock("react-native", () => ({
  Text: "Text", View: "View", Pressable: "Pressable", Alert: { alert: jest.fn() },
  KeyboardAvoidingView: "KeyboardAvoidingView", Platform: { OS: "android" },
  StyleSheet: { create: (styles: unknown) => styles },
  Modal: ({ visible, children }: any) => visible ? children : null,
}));
jest.mock("@expo/vector-icons", () => ({ Ionicons: "Ionicons" }));
jest.mock("@/context/authContext", () => ({ useAuth: () => ({ user: { id: "user" }, sessionKey: "session" }) }));
jest.mock("@/context/workoutContext", () => ({ useWorkout: () => ({ insertWorkout: jest.fn(), workouts: [{ id: "workout" }] }) }));
jest.mock("expo-router", () => ({
  useRouter: () => ({ push: jest.fn() }),
  useLocalSearchParams: () => ({ workoutId: "workout" }),
  useNavigation: () => ({ setOptions: ({ onMenuPress }: any) => { mockOpenMenu = onMenuPress; } }),
}));
jest.mock("@/features/workout-session/components/activeWorkoutSession", () => () => null);
jest.mock("@/utils/timerDisplay", () => ({ TimerDisplay: () => null }));
jest.mock("expo-crypto", () => ({ randomUUID: () => "id" }));
jest.mock("@/services/workoutService", () => ({ workoutService: { insertWorkout: jest.fn() } }));
const host = (name: string) => name as Parameters<TestRenderer.ReactTestInstance["findByType"]>[0];
const trees: TestRenderer.ReactTestRenderer[] = [];
function render(element: React.ReactElement) {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => { tree = TestRenderer.create(element as any); });
  trees.push(tree); return tree;
}
function flattened(style: any): any {
  return Array.isArray(style) ? Object.assign({}, ...style.filter(Boolean).map(flattened)) : style;
}
afterEach(() => { act(() => trees.splice(0).forEach(tree => tree.unmount())); jest.clearAllMocks(); });

describe.each(["light", "dark"] as const)("%s workout button labels", mode => {
  beforeEach(() => { mockMode = mode; });
  it.each([false, true])("uses the matching primary foreground (disabled=%s)", disabled => {
    const press = jest.fn();
    const tree = render(<AppButton title="Save" onPress={press} disabled={disabled} />);
    const button = tree.root.findByType(host("Pressable"));
    expect(button.props.disabled).toBe(disabled);
    expect(flattened(button.props.style({ pressed: false })).backgroundColor).toBe(disabled ? tokens[mode].disabled : tokens[mode].accent);
    const pressedStyle = flattened(button.props.style({ pressed: true }));
    expect(pressedStyle.backgroundColor).toBe(disabled ? tokens[mode].disabled : tokens[mode].accentStrong);
    expect(pressedStyle.opacity).toBeUndefined();
    expect(flattened(tree.root.findByType(host("Text")).props.style).color).toBe(disabled ? tokens[mode].textOnDisabled : tokens[mode].textOnAccent);
    if (!disabled) { act(() => button.props.onPress()); expect(press).toHaveBeenCalledTimes(1); }
  });

  it("retains explicit shared-button text color overrides", () => {
    const tree = render(<AppButton title="Custom" onPress={jest.fn()} textStyle={{ color: "purple" }} />);
    expect(flattened(tree.root.findByType(host("Text")).props.style).color).toBe("purple");
  });

  it("updates Create Workout label colors with existing name validation", () => {
    let form!: UseFormReturn<CreateWorkoutForm>;
    function Harness() {
      form = useForm<CreateWorkoutForm>({ defaultValues: { id: "draft", name: "", exercises: [], circuit_rounds: [] } });
      return <FormProvider {...form}><CreateWorkoutButton /></FormProvider>;
    }
    const tree = render(<Harness />);
    const button = headerSave;
    const label = () => button().props.children.props.children;
    expect(button().props.disabled).toBe(true);
    expect(label().props.style.color).toBe(tokens[mode].textOnDisabled);
    act(() => form.setValue("name", "Workout"));
    expect(button().props.disabled).toBe(false);
    expect(label().props.style.color).toBe(tokens[mode].textOnAccent);
    act(() => form.setValue("name", " "));
    expect(button().props.disabled).toBe(true);
    expect(label().props.style.color).toBe(tokens[mode].textOnDisabled);
  });

  it.each([false, true])("styles the cardio action without changing its disabled prop (%s)", disabled => {
    function Harness() {
      const form = useForm<CreateWorkoutForm>();
      return <FormProvider {...form}><AddCardioButton disabled={disabled} setModalVisible={jest.fn()} appendCardio={jest.fn()} /></FormProvider>;
    }
    const tree = render(<Harness />);
    expect(tree.root.findByType(host("Pressable")).props.disabled).toBe(disabled);
    expect(tree.root.findByType(host("Text")).props.style.color).toBe(disabled ? tokens[mode].textOnDisabled : tokens[mode].textOnAccent);
  });

  it("distinguishes selected blue controls from neutral secondary controls", () => {
    const tree = render(<LoggingStyleSelector selectedLoggingStyle="regular" setSelectedLoggingStyle={jest.fn()} />);
    const labels = tree.root.findAllByType(host("Text"));
    expect(flattened(labels[0].props.style).color).toBe(tokens[mode].textOnAccent);
    expect(flattened(labels[1].props.style).color).toBe(tokens[mode].textPrimary);
  });

  it("uses themed surface icon colors and preserves caller overrides", () => {
    const tree = render(<IconButton icon="close" onPress={jest.fn()} />);
    expect(tree.root.findByType(host("Ionicons")).props.color).toBe(tokens[mode].textPrimary);
    act(() => tree.update(<IconButton icon="close" onPress={jest.fn()} color="purple" /> as any));
    expect(tree.root.findByType(host("Ionicons")).props.color).toBe("purple");
  });

  it.each(["exercise", "circuit"])("keeps the %s add action readable as selection changes", kind => {
    let draft!: UseFormReturn<any>;
    function Harness() {
      const workout = useForm<CreateWorkoutForm>({ defaultValues: { exercises: [] } });
      const form = useForm<any>({ defaultValues: { exercises: [] } });
      draft = form;
      return <FormProvider {...workout}>{kind === "circuit"
        ? <AddCircuitButton control={form.control} getValues={form.getValues} reset={form.reset} workoutId="workout" setModalVisible={jest.fn()} appendExercise={jest.fn()} />
        : <FormProvider {...form}><AddExerciseButton setModalVisible={jest.fn()} appendExercise={jest.fn()} /></FormProvider>}</FormProvider>;
    }
    const tree = render(<Harness />);
    const button = () => tree.root.findByType(host("Pressable"));
    const color = () => tree.root.findByType(host("Text")).props.style.color;
    expect(button().props.disabled).toBe(true);
    expect(color()).toBe(tokens[mode].textOnDisabled);
    expect(flattened(button().props.style({ pressed: false })).opacity).toBe(1);
    act(() => draft.setValue("exercises", [{ exercise_name: "Squat", sets: [] }]));
    expect(button().props.disabled).toBe(false);
    expect(color()).toBe(tokens[mode].textOnAccent);
    act(() => draft.setValue("exercises", []));
    expect(button().props.disabled).toBe(true);
    expect(color()).toBe(tokens[mode].textOnDisabled);
  });

  it("uses themed destructive and secondary foregrounds in workout details", () => {
    const tree = render(<WorkoutDetails />);
    act(() => mockOpenMenu());
    const menuLabel = tree.root.findAllByType(host("Text")).find(text => text.props.children === "Delete Workout")!;
    expect(flattened(menuLabel.props.style).color).toBe(tokens[mode].textDanger);
    act(() => menuLabel.parent!.props.onPress());
    const labels = tree.root.findAllByType(host("Text"));
    const cancel = labels.find(text => text.props.children === "Cancel")!;
    const remove = labels.find(text => text.props.children === "Delete")!;
    expect(flattened(cancel.props.style).color).toBe(tokens[mode].textPrimary);
    expect(flattened(cancel.parent!.props.style({ pressed: false })).backgroundColor).toBe(tokens[mode].surface2);
    expect(flattened(remove.props.style).color).toBe(tokens[mode].textOnDanger);
    expect(flattened(remove.parent!.props.style({ pressed: false })).backgroundColor).toBe(tokens[mode].danger);
  });
});
