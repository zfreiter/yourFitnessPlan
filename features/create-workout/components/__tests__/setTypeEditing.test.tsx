import React from "react";
import TestRenderer, { act } from "react-test-renderer";
import { Alert } from "react-native";
import { FormProvider, useForm, UseFormReturn, useWatch } from "react-hook-form";
import { SetCardCreator } from "../setCardCreator";
import { SetCardEditor } from "../setCardEditor";
import { ExerciseCard } from "../exerciseCard";
import { CreateWorkoutForm, ExerciseSet, Workout, WorkoutExercise } from "@/types/interfaces/types";
import { tokens } from "@/utils/colorTheme";
import { buildWorkoutChanges } from "@/utils/workoutChangeUtils";

let mockMode: "light" | "dark" = "light";
jest.mock("react-native", () => ({
  View: "View", Text: "Text", TextInput: "TextInput", Pressable: "Pressable",
  Alert: { alert: jest.fn() }, StyleSheet: { create: (styles: unknown) => styles },
}));
jest.mock("@expo/vector-icons/Ionicons", () => () => null);
jest.mock("@expo/vector-icons", () => ({ Ionicons: () => null }));
jest.mock("expo-crypto", () => ({ randomUUID: () => "new-id" }));
jest.mock("@/context/colorThemeContext", () => ({ useColorTheme: () => {
  const { tokens } = require("@/utils/colorTheme");
  return { theme: { color: tokens[mockMode], spacing: tokens.spacing } };
} }));
const host = (name: string) => name as Parameters<TestRenderer.ReactTestInstance["findByType"]>[0];
const makeSet = (id: string, parent: string, order: number): ExerciseSet => ({
  id, workout_exercise_id: parent, set_order: order, is_warmup: 0, is_max: 0,
  reps: 8, weight: 42.5, time: 30, distance: 1.25,
});
function fixture(): CreateWorkoutForm & { exercises: WorkoutExercise[] } {
  const exercise = (id: string): WorkoutExercise => ({
    id, workout_id: "workout", exercise_id: "catalog", exercise_name: "Squat", exercise_order: 0,
    validUnits: ["reps", "weight", "time", "distance"],
    sets: [makeSet(`${id}-one`, id, 1), makeSet(`${id}-two`, id, 2)],
  });
  return { id: "workout", name: "Workout", workoutType: "strength", scheduled_datetime: "2030-01-01T12:00:00.000Z",
    is_completed: 0, exercises: [exercise("first"), { ...exercise("second"), exercise_order: 1 }],
    cardio_entries: [], circuit_rounds: [] };
}
type Kind = "creator" | "editor" | "card";
let form: UseFormReturn<CreateWorkoutForm>;
let tree: TestRenderer.ReactTestRenderer;
async function mount(kind: Kind, initial: CreateWorkoutForm = fixture()) {
  function Harness() {
    const methods = useForm<CreateWorkoutForm>({ defaultValues: initial });
    form = methods;
    const exercises = useWatch({ control: methods.control, name: "exercises" });
    return <FormProvider {...methods}>{(exercises ?? []).map((exercise, exerciseIndex) => kind === "card"
      ? <ExerciseCard key={exercise.id} exercise={exercise} exerciseOrder={exerciseIndex} />
      : exercise.sets.map((set, setIndex) => kind === "creator"
        ? <SetCardCreator key={set.id} exerciseIndex={exerciseIndex} setIndex={setIndex} validUnits={exercise.validUnits} />
        : <SetCardEditor key={set.id} set={set} setOrder={setIndex} exerciseOrder={exerciseIndex}
            displayLabel={setIndex + 1} control={methods.control} validUnits={exercise.validUnits} />))}</FormProvider>;
  }
  await act(async () => { tree = TestRenderer.create(<Harness /> as any); });
}
function cards(kind: Kind) { return tree.root.findAllByType(kind === "creator" ? SetCardCreator : SetCardEditor); }
function cycleButton(kind: Kind, cardIndex = 0) {
  return cards(kind)[cardIndex].findByProps({ testID: "set-type-cycle" });
}
async function tap(kind: Kind, cardIndex = 0) {
  await act(async () => cycleButton(kind, cardIndex).props.onPress());
}
async function choose(kind: Kind, cardIndex: number, type: "W" | "S" | "M") {
  const title = { W: "Warmup", S: "Working", M: "Max" }[type];
  for (let i = 0; i < 3 && !cycleButton(kind, cardIndex).props.accessibilityLabel.endsWith(title); i++) {
    await tap(kind, cardIndex);
  }
  expect(cycleButton(kind, cardIndex).props.accessibilityLabel).toContain(title);
}
afterEach(async () => { await act(async () => tree?.unmount()); jest.clearAllMocks(); });

describe.each(["creator", "editor", "card"] as const)("%s set type editing", kind => {
  it("cycles S → W → M → S on each tap, preserving all metrics, IDs and other sets", async () => {
    await mount(kind);
    const before = JSON.parse(JSON.stringify(form.getValues()));
    for (const [warmup, max] of [[1, 0], [0, 1], [0, 0], [1, 0], [0, 1]] as const) {
      await tap(kind);
      const expected = JSON.parse(JSON.stringify(before));
      expected.exercises[0].sets[0].is_warmup = warmup;
      expected.exercises[0].sets[0].is_max = max;
      expect(form.getValues()).toEqual(expected);
      expect(Alert.alert).not.toHaveBeenCalled();
    }
    expect(form.getFieldState("exercises.0.sets.0.is_max").isDirty).toBe(true);
  });

  it("uses current form flags for rapid taps before React rerenders", async () => {
    await mount(kind);
    const press = cycleButton(kind).props.onPress;
    await act(async () => { press(); press(); press(); press(); });
    expect(form.getValues("exercises.0.sets.0")).toMatchObject({ is_warmup: 1, is_max: 0, reps: 8, weight: 42.5, time: 30, distance: 1.25 });
    expect(cycleButton(kind).props.accessibilityLabel).toContain("Warmup");
    expect(Alert.alert).not.toHaveBeenCalled();
  });

  it("keeps sets independent, including a second exercise", async () => {
    await mount(kind);
    await choose(kind, 0, "W"); await choose(kind, 1, "M"); await choose(kind, 2, "W");
    expect((form.getValues("exercises") ?? []).flatMap(exercise => exercise.sets.map(set => [set.is_warmup, set.is_max])))
      .toEqual([[1, 0], [0, 1], [1, 0], [0, 0]]);
  });

  it("hydrates saved types and remains editable after resetting a reopened workout", async () => {
    const initial = fixture();
    initial.exercises[0].sets[0].is_warmup = 1;
    initial.exercises[0].sets[1].is_max = 1;
    await mount(kind, initial);
    expect(cycleButton(kind).props.accessibilityLabel).toContain("Warmup");
    await choose(kind, 0, "M"); await choose(kind, 1, "S");
    const saved = JSON.parse(JSON.stringify(form.getValues()));
    await act(async () => form.reset(saved));
    expect(form.getValues("exercises.0.sets.0")).toMatchObject({ is_warmup: 0, is_max: 1 });
    expect(form.getValues("exercises.0.sets.1")).toMatchObject({ is_warmup: 0, is_max: 0 });
    await choose(kind, 0, "W");
    expect(form.getValues("exercises.0.sets.0")).toMatchObject({ is_warmup: 1, is_max: 0, reps: 8, weight: 42.5, time: 30, distance: 1.25 });
  });

  it("leaves unit inputs functional after type changes", async () => {
    await mount(kind); await choose(kind, 0, "M");
    const input = cards(kind)[0].findAllByType(host("TextInput"))[0];
    await act(async () => input.props.onChangeText("12"));
    expect(form.getValues("exercises.0.sets.0")).toMatchObject({ reps: 12, is_warmup: 0, is_max: 1 });
  });
});

describe.each(["light", "dark"] as const)("%s set cycle appearance", mode => {
  it.each(["creator", "editor", "card"] as const)("shows an interactive %s label with themed contrast", async kind => {
    mockMode = mode; await mount(kind); await tap(kind);
    const button = cycleButton(kind);
    expect(button.props.accessibilityRole).toBe("button");
    expect(button.props.accessibilityHint).toContain("Tap to cycle");
    expect(button.props.accessibilityLabel).toContain("Warmup");
    expect(button.props.style({ pressed: false })[2].backgroundColor).toBe(kind === "creator" ? tokens[mode].accent : tokens[mode].input);
    expect(button.findAllByType(host("Text"))[0].props.style.color).toBe(kind === "creator" ? tokens[mode].textOnAccent : tokens[mode].textPrimary);
  });
});

it("renumbers only Working sets as other sets cycle between types", async () => {
  await mount("card");
  const labels = () => [0, 1].map(index => cycleButton("card", index).findAllByType(host("Text"))[0].props.children);
  expect(labels()).toEqual([1, 2]);
  await tap("card"); expect(labels()).toEqual(["W", 1]);
  await tap("card"); expect(labels()).toEqual(["M", 1]);
  await tap("card"); expect(labels()).toEqual([1, 2]);
});

it("produces a set update through the existing session change detector without inserts or deletes", async () => {
  const baseline = { ...fixture(), user_id: "user" } as Workout;
  await mount("card", baseline); await choose("card", 0, "W");
  const changes = buildWorkoutChanges(baseline, { ...form.getValues(), user_id: "user" } as Workout);
  expect(changes.setsToUpdate).toHaveLength(1);
  expect(changes.setsToUpdate[0]).toMatchObject({ id: "first-one", is_warmup: 1, is_max: 0, reps: 8, weight: 42.5 });
  expect(changes.setsToInsert).toEqual([]); expect(changes.setIdsToDelete).toEqual([]);
});
