import React from "react";
import TestRenderer, { act } from "react-test-renderer";
import ActiveWorkoutSession from "../activeWorkoutSession";
import { Workout, WorkoutExercise } from "@/types/interfaces/types";

jest.mock("../UnsavedChangesModal", () => ({ UnsavedChangesModal: () => null }));
jest.mock("../SaveAsTemplate", () => ({ SaveAsTemplate: () => null }));

const mockScrollTo = jest.fn();
const mockRegistered = jest.fn();
const mockContent = {};
let mockY = 850;
jest.mock("@/hooks/useWorkoutLeaveGuard", () => ({ useWorkoutLeaveGuard: () => ({ leaveError: null, modalProps: { visible: false } }) }));
jest.mock("react-native", () => {
  const React = require("react");
  return {
    View: "View", Text: "Text", Pressable: "Pressable", Alert: { alert: jest.fn() },
    KeyboardAvoidingView: "KeyboardAvoidingView", Platform: { OS: "android" },
    StyleSheet: { create: (styles: unknown) => styles },
    ScrollView: React.forwardRef((props: any, ref: any) => {
      React.useImperativeHandle(ref, () => ({ scrollTo: mockScrollTo }));
      React.useLayoutEffect(() => {
        props.innerViewRef.current = mockContent;
        props.onLayout({ nativeEvent: { layout: { height: 400 } } });
      }, [props.innerViewRef]);
      return React.createElement("ScrollView", props, props.children);
    }),
  };
});
jest.mock("react-native-safe-area-context", () => ({ SafeAreaView: "SafeAreaView" }));
jest.mock("@expo/vector-icons", () => ({ Ionicons: () => null }));
jest.mock("@/context/colorThemeContext", () => ({ useColorTheme: () => ({ theme: {
  color: { surface: "#ffffff" }, spacing: { lg: 16, screenPadding: 16 },
} }) }));
jest.mock("@/context/WorkoutSessionContext", () => ({
  WorkoutSessionProvider: ({ children }: any) => children,
  useWorkoutSession: () => ({ isUpdateNeeded: false }),
}));
jest.mock("@/features/create-workout/components/addExerciseModal", () => ({ AddExerciseModal: () => null }));
jest.mock("@/features/create-workout/components/addCircuitModal", () => ({ AddCircuitModal: () => null }));
jest.mock("@/features/create-workout/components/cardioBuilder", () => ({ CardioBuilder: () => null }));
jest.mock("@/features/create-workout/components/nameInput", () => ({ NameInput: () => null }));
jest.mock("@/features/create-workout/components/dateTimePicker", () => ({ DateTimePickerInput: () => null }));
jest.mock("@/features/create-workout/components/descriptionInput", () => ({ DescriptionInput: () => null }));
jest.mock("@/features/create-workout/components/durationWheelPicker", () => () => null);
jest.mock("@/features/create-workout/components/perceivedEffort", () => ({ PerceivedEffortInput: () => null }));
jest.mock("@/features/create-workout/components/complete", () => ({ CompleteWorkoutButton: () => null }));
jest.mock("../updateManagerFabButton", () => () => null);
jest.mock("@/features/create-workout/components/exerciseCard", () => ({ ExerciseCard: (props: any) => {
  const React = require("react");
  const node = React.useRef(null);
  if (!node.current) node.current = { measureLayout: (relative: unknown, success: any) => {
    expect(relative).toBe(mockContent);
    success(0, mockY, 300, 600);
  } };
  React.useLayoutEffect(() => {
    mockRegistered(props.exercise.id);
    props.onExerciseLayout?.(props.exercise.id, node.current, "ref");
    return () => props.onExerciseLayout?.(props.exercise.id, null, "ref");
  }, [props.exercise.id, props.onExerciseLayout]);
  // No onLayout callback is emitted, even when the existing card moves.
  return React.createElement("Card", props, props.movementControls, props.groupHeader);
} }));
type Kind = "strength" | "superset" | "compound_set" | "circuit";
const host = (name: string) => name as Parameters<TestRenderer.ReactTestInstance["findByType"]>[0];
let tree: TestRenderer.ReactTestRenderer;
let frames: Map<number, FrameRequestCallback>;
let frameId: number;
function workout(kind: Kind): Workout {
  let exercises: WorkoutExercise[] = ["a", "b", "c", "d"].map((id, exercise_order) => ({
    id, workout_id: "workout", exercise_id: "shared-catalog", exercise_name: id, exercise_order,
    validUnits: ["reps"], sets: [],
  }));
  if (kind === "superset" || kind === "compound_set") exercises = exercises.map((value, index) => index < 2
    ? { ...value, group_id: "pair", group_type: kind } : value);
  if (kind === "circuit") exercises = exercises.map((value, index) => ({ ...value,
    group_id: index < 2 ? "one" : "two", circuit_id: index < 2 ? "one" : "two", group_type: "circuit", round_number: 3,
  }));
  return { id: "workout", user_id: "user", name: "Workout", workoutType: kind === "circuit" ? "circuit" : "strength",
    scheduled_datetime: "2030-01-01T12:00:00.000Z", is_completed: 0, exercises, cardio_entries: [],
    circuit_rounds: kind === "circuit" ? ["one", "two"].map(id => ({ id, workout_id: "workout", round_number: 3, rest_after_round: 30 })) : [],
  };
}
function frame() { const callbacks = [...frames.values()]; frames.clear(); callbacks.forEach(callback => callback(0)); }
function move(label: string) { act(() => tree.root.findByProps({ accessibilityLabel: label }).props.onPress()); }
beforeEach(() => {
  frames = new Map(); frameId = 0; mockY = 850; mockScrollTo.mockClear(); mockRegistered.mockClear();
  global.requestAnimationFrame = jest.fn(callback => { frames.set(++frameId, callback); return frameId; });
  global.cancelAnimationFrame = jest.fn(id => { frames.delete(id); });
});
afterEach(() => act(() => tree?.unmount()));

it.each(["strength", "superset", "compound_set", "circuit"] as const)("wires the actual %s workout-session screen and follows reused cards without onLayout", kind => {
  act(() => { tree = TestRenderer.create(<ActiveWorkoutSession workout={workout(kind)} /> as any); });
  const originalRegistrations = mockRegistered.mock.calls.length;
  const down = kind === "circuit" ? "Move Circuit 1 down" : `Move ${kind === "strength" ? "a" : "a and b"} down`;
  move(down);
  expect(mockScrollTo).not.toHaveBeenCalled(); frame();
  expect(mockScrollTo).toHaveBeenLastCalledWith({ y: 850, animated: true });
  const scroll = tree.root.findByType(host("ScrollView"));
  act(() => scroll.props.onScroll({ nativeEvent: { contentOffset: { y: 850 } } }));
  mockY = 120;
  const up = kind === "circuit" ? "Move Circuit 2 up" : `Move ${kind === "strength" ? "a" : "a and b"} up`;
  move(up); frame();
  expect(mockScrollTo).toHaveBeenLastCalledWith({ y: 120, animated: true });
  expect(mockScrollTo).toHaveBeenCalledTimes(2);
  expect(mockRegistered).toHaveBeenCalledTimes(originalRegistrations);
});

it("keeps session manual drag cancellation and keyboard tap behavior", () => {
  act(() => { tree = TestRenderer.create(<ActiveWorkoutSession workout={workout("strength")} /> as any); });
  move("Move a down");
  const scroll = tree.root.findByType(host("ScrollView"));
  act(() => scroll.props.onScrollBeginDrag()); frame();
  expect(mockScrollTo).not.toHaveBeenCalled();
  expect(scroll.props.keyboardShouldPersistTaps).toBe("handled");
});
