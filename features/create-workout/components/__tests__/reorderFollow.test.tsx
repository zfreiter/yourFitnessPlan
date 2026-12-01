import React from "react";
import TestRenderer, { act } from "react-test-renderer";
import { FormProvider, useForm, UseFormReturn, useWatch } from "react-hook-form";
import { StrengthBuilder } from "../strengthBuilder";
import { CircuitBuilder } from "../circuitBuilder";
import { AddExerciseModal } from "../addExerciseModal";
import { useExerciseReorderScroll } from "@/hooks/useExerciseReorderScroll";
import { CreateWorkoutForm, WorkoutExercise } from "@/types/interfaces/types";

jest.mock("react-native", () => ({ View: "View", Text: "Text", Pressable: "Pressable", Alert: { alert: jest.fn() }, StyleSheet: { create: (styles: unknown) => styles } }));
jest.mock("@expo/vector-icons", () => ({ Ionicons: () => null }));
jest.mock("@/context/colorThemeContext", () => ({ useColorTheme: () => ({ theme: { color: { surface: "#ffffff" }, spacing: { lg: 16 } } }) }));
jest.mock("../addExerciseModal", () => ({ AddExerciseModal: () => null }));
jest.mock("../addCircuitModal", () => ({ AddCircuitModal: () => null }));
const mockGeometry = new Map<string, { y: number; height: number }>();
const measureCircuit = jest.fn();
jest.mock("../exerciseCard", () => ({ ExerciseCard: (props: any) => {
  const React = require("react");
  const native = React.useRef(null);
  if (!native.current) native.current = { measureLayout: (_content: unknown, success: any) => {
    const geometry = mockGeometry.get(props.exercise.id) ?? { y: 850, height: 180 };
    success(0, geometry.y, 300, geometry.height);
  } };
  React.useLayoutEffect(() => {
    props.onExerciseLayout?.(props.exercise.id, native.current, "ref");
    return () => props.onExerciseLayout?.(props.exercise.id, null, "ref");
  }, [props.exercise.id, props.onExerciseLayout]);
  // This mock deliberately NEVER emits onLayout, including after reorders.
  return React.createElement("Card", props, props.movementControls, props.groupHeader);
} }));
type Kind = "strength" | "superset" | "compound_set" | "circuit";
const host = (name: string) => name as Parameters<TestRenderer.ReactTestInstance["findByType"]>[0];
const scrollTo = jest.fn();
let frames: Map<number, FrameRequestCallback>;
let frameId: number;
let form: UseFormReturn<CreateWorkoutForm>;
let follower: ReturnType<typeof useExerciseReorderScroll>;
let tree: TestRenderer.ReactTestRenderer;
const requested = jest.fn();
function exercise(id: string): WorkoutExercise {
  return { id, workout_id: "workout", exercise_id: "same-catalog", exercise_name: id, exercise_order: 0,
    validUnits: ["reps"], sets: [{ id: `${id}-set`, workout_exercise_id: id, reps: 12, set_order: 1, is_warmup: 0, is_max: 0 }] };
}
function fixture(kind: Kind, direction: "up" | "down") {
  let values = [exercise("a"), exercise("b"), exercise("c")];
  if (kind === "superset" || kind === "compound_set") {
    values = values.map((value, index) => index < 2 ? { ...value, group_id: "pair", group_type: kind } : value);
    if (direction === "up") values = [values[2], values[0], values[1]];
  }
  if (kind === "circuit") values = [...values, exercise("d")].map((value, index) => ({
    ...value, group_type: "circuit", group_id: index < 2 ? "round-one" : "round-two",
    circuit_id: index < 2 ? "round-one" : "round-two", round_number: 3,
  }));
  return values.map((value, index) => ({ ...value, exercise_order: index }));
}
function mount(kind: Kind, initial: WorkoutExercise[]) {
  function Harness() {
    form = useForm<CreateWorkoutForm>({ defaultValues: {
      id: "workout", name: "Keep this", exercises: initial,
      circuit_rounds: kind === "circuit" ? ["round-one", "round-two"].map(id => ({ id, workout_id: "workout", round_number: 3, rest_after_round: 30 })) : [],
    } });
    const values = useWatch({ control: form.control, name: "exercises" }) ?? [];
    follower = useExerciseReorderScroll(values.map(value => value.id));
    follower.scrollRef.current = { scrollTo } as any;
    follower.contentRef.current = {} as any;
    const moved = (id: string) => {
      requested(id);
      follower.followExercise(id, (form.getValues("exercises") ?? []).map(value => value.id));
    };
    return <FormProvider {...form}>{kind === "circuit"
      ? <CircuitBuilder groupedPresentation onExerciseMoved={moved} onExerciseLayout={follower.onExerciseLayout} />
      : <StrengthBuilder onExerciseMoved={moved} onExerciseLayout={follower.onExerciseLayout} />}</FormProvider>;
  }
  act(() => { tree = TestRenderer.create(<Harness /> as any, {
    createNodeMock: element => {
      const anchor = element.props.testID === "circuit-group-round-one" ? "a"
        : element.props.testID === "circuit-group-round-two" ? "c" : undefined;
      return anchor ? { measureLayout: (relative: unknown, success: (...args: number[]) => void) => {
        measureCircuit(anchor, relative, success);
      } } : null;
    },
  }); });
  follower.onViewportLayout({ nativeEvent: { layout: { height: 400 } } } as any);
}
function move(label: string) {
  const button = tree.root.findByProps({ accessibilityLabel: label });
  act(() => button.props.onPress());
}
function layout(id: string, y = 850, height = 180) {
  const card = tree.root.findAllByType(host("Card")).find(node => node.props.exercise.id === id)!;
  card.props.onExerciseLayout(id, { measureLayout: (_relative: unknown, success: any) => success(0, y, 300, height) });
}
function frame() { const callbacks = [...frames.values()]; frames.clear(); callbacks.forEach(callback => callback(0)); }
beforeEach(() => {
  frames = new Map(); frameId = 0; scrollTo.mockClear(); requested.mockClear(); mockGeometry.clear();
  measureCircuit.mockReset().mockImplementation((anchor, _relative, success) => {
    const { y, height } = mockGeometry.get(anchor) ?? { y: 850, height: 180 };
    success(0, y, 300, height);
  });
  global.requestAnimationFrame = jest.fn(callback => { frames.set(++frameId, callback); return frameId; });
  global.cancelAnimationFrame = jest.fn(id => { frames.delete(id); });
});
afterEach(() => act(() => tree?.unmount()));

describe.each(["strength", "superset", "compound_set", "circuit"] as const)("%s reorder follow", kind => {
  it.each(["up", "down"] as const)("follows the moved block's stable first exercise moving %s without onLayout", direction => {
    const initial = fixture(kind, direction);
    mount(kind, initial);
    const anchor = kind === "strength" ? (direction === "up" ? "c" : "a") : kind === "circuit" && direction === "up" ? "c" : "a";
    const label = kind === "circuit" ? `Move Circuit ${direction === "up" ? 2 : 1} ${direction}`
      : `Move ${kind === "strength" ? anchor : "a and b"} ${direction}`;
    move(label);
    expect(requested).toHaveBeenCalledWith(anchor);
    expect(scrollTo).not.toHaveBeenCalled();
    const current = form.getValues("exercises")!;
    expect(current.map(value => value.id)).not.toEqual(initial.map(value => value.id));
    expect(current).toEqual(current.map((value, index) => ({ ...initial.find(original => original.id === value.id)!, exercise_order: index })));
    mockGeometry.set(anchor, { y: 850, height: 220 });
    frame(); // Existing card refs are reused; no card layout callback is fired.
    expect(scrollTo).toHaveBeenCalledWith({ y: 850, animated: true });
  });

  it("follows the same exercise/block down and back up without remounting or layout callbacks", () => {
    mount(kind, fixture(kind, "down"));
    const down = kind === "circuit" ? "Move Circuit 1 down" : `Move ${kind === "strength" ? "a" : "a and b"} down`;
    move(down); frame();
    expect(requested).toHaveBeenLastCalledWith("a");
    expect(scrollTo).toHaveBeenLastCalledWith({ y: 850, animated: true });
    follower.onScroll({ nativeEvent: { contentOffset: { y: 850 } } } as any);
    mockGeometry.set("a", { y: 120, height: 600 });
    const up = kind === "circuit" ? "Move Circuit 2 up" : `Move ${kind === "strength" ? "a" : "a and b"} up`;
    move(up); frame();
    expect(requested.mock.calls.map(call => call[0])).toEqual(["a", "a"]);
    expect(scrollTo).toHaveBeenLastCalledWith({ y: 120, animated: true });
    expect(scrollTo).toHaveBeenCalledTimes(2);
  });

  it("does not request a follow when a boundary movement is invoked", () => {
    mount(kind, fixture(kind, "down"));
    const disabled = tree.root.findAllByType(host("Pressable")).filter(node => node.props.accessibilityLabel?.startsWith("Move ") && node.props.disabled);
    expect(disabled).toHaveLength(2);
    const before = JSON.parse(JSON.stringify(form.getValues()));
    act(() => disabled.forEach(button => button.props.onPress()));
    expect(form.getValues()).toEqual(before);
    expect(requested).not.toHaveBeenCalled();
    expect(scrollTo).not.toHaveBeenCalled();
  });
});

it("aligns a grouped circuit from its header at both viewport edges", () => {
  mount("circuit", fixture("circuit", "down"));
  expect(tree.root.findAllByType(host("Card")).find(card => card.props.exercise.id === "a")!
    .props.onExerciseLayout).toBeUndefined();
  mockGeometry.set("a", { y: 510, height: 420 });
  move("Move Circuit 1 down"); frame();
  expect(scrollTo).toHaveBeenLastCalledWith({ y: 510, animated: true });
  follower.onScroll({ nativeEvent: { contentOffset: { y: 510 } } } as any);
  mockGeometry.set("a", { y: 215, height: 210 });
  move("Move Circuit 2 up"); frame();
  expect(scrollTo).toHaveBeenLastCalledWith({ y: 215, animated: true });
});

it("ignores an in-flight circuit measurement after a manual drag", () => {
  mount("circuit", fixture("circuit", "down"));
  let complete!: (...args: number[]) => void;
  measureCircuit.mockImplementation((_anchor, _relative, success) => { complete = success; });
  move("Move Circuit 1 down"); frame();
  expect(measureCircuit).toHaveBeenCalledTimes(1);
  follower.cancelFollow();
  follower.onScroll({ nativeEvent: { contentOffset: { y: 100 } } } as any);
  complete(0, 510, 300, 420);
  expect(scrollTo).not.toHaveBeenCalled();
});

it("does not follow additions, deletions or value edits", () => {
  mount("strength", fixture("strength", "down"));
  const add = tree.root.findByType(AddExerciseModal).props.appendExercise;
  act(() => add(exercise("new")));
  layout("new"); frame();
  const first = tree.root.findAllByType(host("Card"))[0];
  act(() => first.props.onDelete());
  act(() => form.setValue("exercises.0.sets.0.reps", 99));
  layout("b"); frame();
  expect(requested).not.toHaveBeenCalled();
  expect(scrollTo).not.toHaveBeenCalled();
});
