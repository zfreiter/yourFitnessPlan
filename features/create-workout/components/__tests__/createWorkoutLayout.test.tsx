import React from "react";
import TestRenderer, { act } from "react-test-renderer";
import { Platform } from "react-native";
import { UseFormReturn } from "react-hook-form";
import CreateWorkout from "@/app/(app)/CreateWorkout";
import { CreateWorkoutForm } from "@/types/interfaces/types";
import { workoutService } from "@/services/workoutService";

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
  const navigation = {dispatch: (...args: unknown[]) => mockDispatch(...args)};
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
const footer = () => tree.root.findByProps({ testID: "create-workout-footer" });
const alerts = (node: TestRenderer.ReactTestInstance) => node.findAllByProps({ accessibilityRole: "alert" });
const save = () => footer().findByType(host("Pressable"));
beforeEach(() => { jest.mocked(workoutService.getWorkoutById).mockResolvedValue(null); });
afterEach(async () => {
  await act(async () => tree?.unmount());
  jest.resetAllMocks();
  mockUser = "user";
  mockSession = 1;
  mockFocused = true;
});

it.each(["strength", "circuit", "cardio"] as const)("keeps the %s footer outside the growing scroll content", async type => {
  await mount(type);
  const initialFooter = footer();
  const initialStyle = initialFooter.props.style;
  await act(async () => {
    if (type === "cardio") {
      mockForm.setValue("cardio_entries", Array.from({ length: 30 }, (_, i) => ({ id: `cardio-${i}` })) as any);
    } else {
      mockForm.setValue("exercises", Array.from({ length: 30 }, (_, i) => ({ id: `exercise-${i}`, sets: [] })) as any);
    }
  });
  expect(scroll().findAllByProps({ testID: "exercise-row" }).length).toBeGreaterThanOrEqual(30);
  expect(scroll().findAllByProps({ testID: "create-workout-footer" })).toHaveLength(0);
  expect(footer()).toBe(initialFooter);
  expect(footer().props.style).toEqual(initialStyle);
  expect(footer().props.style.flexShrink).toBe(0);
  expect(footer().props.style.marginTop).toBeUndefined();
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
  expect(alerts(footer())).toHaveLength(0);
  expect(save().props.disabled).toBe(true);
  expect(save().props.accessibilityState.disabled).toBe(true);
  await act(async () => mockForm.setValue("circuit_rounds", []));
  expect(save().props.disabled).toBe(false);
  expect(mockForm.getValues("name")).toBe("Circuit workout");
});

it.each(["android", "ios"])("keeps the footer inside keyboard avoidance with the navigation offset on %s", async os => {
  const previousOS = Platform.OS;
  Object.defineProperty(Platform, "OS", { value: os, configurable: true });
  try {
    await mount();
    const keyboard = tree.root.findByType(host("KeyboardAvoidingView"));
    expect(keyboard.props.behavior).toBe(os === "ios" ? "padding" : "height");
    expect(keyboard.props.keyboardVerticalOffset).toBe(88);
    expect(keyboard.findByProps({ testID: "create-workout-footer" })).toBe(footer());
    expect(scroll().props.keyboardShouldPersistTaps).toBe("handled");
    expect(scroll().props.nestedScrollEnabled).toBe(true);
    expect(tree.root.findByType(host("SafeAreaView")).props.edges).toEqual(["bottom"]);
    expect(footer().props.style.marginBottom).toBeUndefined();
  } finally { Object.defineProperty(Platform, "OS", { value: previousOS, configurable: true }); }
});
