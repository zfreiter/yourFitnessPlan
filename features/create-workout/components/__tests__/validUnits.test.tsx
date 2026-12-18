import React from "react";
import { Pressable, ScrollView, Text, TextInput } from "react-native";
import TestRenderer, { act } from "react-test-renderer";
import { FormProvider, useFieldArray, useForm } from "react-hook-form";
import type { UseFieldArrayReplace } from "react-hook-form";
import type { AddExerciseForm, CreateWorkoutForm, Exercise, ValidUnit, WorkoutExercise } from "@/types/interfaces/types";
import { SetCardCreator } from "../setCardCreator";
import { SetCardEditor } from "../setCardEditor";
import { ExerciseCard } from "../exerciseCard";
import { ManualSetField } from "../addExerciseModal/manualSetField";
import { NestedExerciseSetArray } from "../addExerciseModal/nestedExerciseSetArray";
import { SetBuilder } from "../addExerciseModal/setBuilder";
import { AddExerciseButton } from "../addExerciseModal/addExerciseButton";
import { ExerciseLibraryModal } from "../addExerciseModal/exerciseLibraryModal";
import { CircuitExercisePicker } from "../addCircuitModal/circuitExercisePicker";
import { ExerciseSetFields } from "../addCircuitModal/exerciseSetFields";
import type { CreateCircuitForm } from "@/types/interfaces/types";

jest.mock("react-native", () => {
  const React = jest.requireActual<typeof import("react")>("react");
  return {
    Pressable: "Pressable", Text: "Text", TextInput: "TextInput", View: "View",
    Keyboard: { dismiss: jest.fn() },
    ScrollView: "ScrollView", Modal: "Modal", StyleSheet: { create: <T,>(styles: T) => styles },
    FlatList: ({ data, renderItem }: { data: Exercise[]; renderItem: (info: { item: Exercise; index: number }) => React.ReactNode }) =>
      React.createElement("View", null, data.map((item, index) => React.createElement(React.Fragment, { key: item.id }, renderItem({ item, index })))),
  };
});
jest.mock("react-native-safe-area-context", () => ({ SafeAreaView: "SafeAreaView" }));
jest.mock("@expo/vector-icons/Ionicons", () => () => null);
jest.mock("@expo/vector-icons", () => ({ Ionicons: () => null }));
jest.mock("@/context/colorThemeContext", () => ({ useColorTheme: () => ({ theme: { color: {}, spacing: {}, fonts: {} } }) }));
const mockLibrary: Exercise[] = [];
jest.mock("@/context/workoutContext", () => ({ useWorkout: () => ({ exercises: mockLibrary }) }));
jest.mock("expo-crypto", () => { let id = 0; return { randomUUID: () => `unit-${++id}` }; });

const metrics: ValidUnit[] = ["reps", "weight", "time", "distance"];
const cases: { label: string; units: ValidUnit[] | undefined }[] = [
  { label: "reps and weight", units: ["reps", "weight"] },
  { label: "reps", units: ["reps"] },
  { label: "time", units: ["time"] },
  { label: "time and distance", units: ["time", "distance"] },
  { label: "reps, weight and time", units: ["reps", "weight", "time"] },
  { label: "empty units", units: [] },
  { label: "missing units", units: undefined },
];
function libraryExercise(id: string, units: ValidUnit[] | undefined): Exercise {
  const exercise: Exercise = { id, name: id, description: "", types: ["strength"], validUnits: units ?? [], musclesTargeted: [], equipment: [], difficulty: "beginner", noWeight: false };
  // Exercise library data can arrive without units; exercise the runtime fallback.
  if (units === undefined) Reflect.deleteProperty(exercise, "validUnits");
  return exercise;
}
function workoutExercise(id: string, units: ValidUnit[] | undefined): WorkoutExercise {
  const exercise: WorkoutExercise = { id, workout_id: "workout", exercise_id: id, exercise_name: id, exercise_order: 0, validUnits: units ?? [], sets: [] };
  if (units === undefined) Reflect.deleteProperty(exercise, "validUnits");
  return exercise;
}
const supported = (set: WorkoutExercise["sets"][number]) => metrics.filter(unit => set[unit] !== undefined);
const inputs = (tree: TestRenderer.ReactTestRenderer | TestRenderer.ReactTestInstance) =>
  ("root" in tree ? tree.root : tree).findAll(node => Object.is(node.type, TextInput));
function press(tree: TestRenderer.ReactTestRenderer, label: string) {
  const button = tree.root.findAll(node => Object.is(node.type, Pressable)).find(node =>
    node.findAll(child => Object.is(child.type, Text)).some(text => text.props.children === label));
  if (!button) throw new Error(`Missing button: ${label}`);
  act(() => button.props.onPress());
}
let trees: TestRenderer.ReactTestRenderer[] = [];
afterEach(() => { act(() => trees.forEach(tree => tree.unmount())); trees = []; mockLibrary.length = 0; });
function mount(element: Parameters<typeof TestRenderer.create>[0]) {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => { tree = TestRenderer.create(element); });
  trees.push(tree);
  return tree;
}
type AddMethods = ReturnType<typeof useForm<AddExerciseForm>>;
function mountAdd(exercises: WorkoutExercise[], content: (methods: AddMethods, fields: WorkoutExercise[], replace: UseFieldArrayReplace<AddExerciseForm, "exercises">) => React.ReactNode) {
  let api!: AddMethods;
  function Harness() {
    const methods = useForm<AddExerciseForm>({ defaultValues: { logging_style: "straight", exercises } });
    const { fields, replace } = useFieldArray({ control: methods.control, name: "exercises" });
    api = methods;
    return <FormProvider {...methods}>{content(methods, fields, replace)}</FormProvider>;
  }
  const tree = mount(<Harness />);
  return { tree, get api() { return api; } };
}

function mountAutoFill(exercises: WorkoutExercise[], style: "regular" | "superset" | "compound_set" = "regular") {
  return mountAdd(exercises, (methods, fields) =>
    <SetBuilder control={methods.control} exerciseFields={fields} selectedLoggingStyle={style} entryMethodSelector="auto_fill" />);
}

describe("valid-unit component contracts", () => {
  it("preserves weight text while sending numeric values to paired manual sets before blur", () => {
    const {tree, api} = mountAdd(["a", "b"].map(id => workoutExercise(id, ["reps", "weight"])),
      (methods, fields) => <ManualSetField control={methods.control} exerciseFields={fields} />);
    press(tree, "Add Set");
    const change = (index: number, text: string) => act(() => inputs(tree)[index].props.onChangeText(text));
    expect(inputs(tree)[1].props.keyboardType).toBe("decimal-pad");
    expect(inputs(tree)[0].props.keyboardType).toBe("number-pad");
    change(0, "10");
    change(0, "10.5");
    change(3, "135.75");
    for (const text of ["2", "22", "22.", "22.5", "22.50", "22.", "22", "", ".", ".5", "0", "0,5"]) {
      change(1, text);
      expect(inputs(tree)[1].props.value).toBe(text);
      expect(api.getValues("exercises.0.sets.0.weight")).toBe(
        text === "" || text === "." ? undefined : Number(text.replace(",", ".")));
    }
    for (const invalid of ["1.2.3", "1e3", "NaN", "-1", "1,2.3", "9".repeat(400)]) change(1, invalid);
    expect(api.getValues("exercises.0.sets.0")).toMatchObject({reps: 10, weight: 0.5});
    expect(api.getValues("exercises.1.sets.0.weight")).toBe(135.75);
    act(() => inputs(tree)[1].props.onBlur());
    expect(inputs(tree)[1].props.value).toBe("0.5");
    change(1, "22.");
    act(() => api.setValue("exercises.0.sets.0.weight", 102.5));
    expect(inputs(tree)[1].props.value).toBe("102.5");
  });

  it("retains circuit weight drafts and rejects fractional reps", () => {
    let api!: ReturnType<typeof useForm<CreateCircuitForm>>;
    function Harness() {
      api = useForm<CreateCircuitForm>({defaultValues: {exercises: [workoutExercise("row", ["reps", "weight"])]}});
      const {fields, remove} = useFieldArray({control: api.control, name: "exercises"});
      return <ExerciseSetFields control={api.control} exerciseFields={fields} remove={remove} />;
    }
    const tree = mount(<Harness />);
    press(tree, "Add Set");
    act(() => inputs(tree)[0].props.onChangeText("8.5"));
    act(() => inputs(tree)[1].props.onChangeText("102."));
    expect(inputs(tree)[1].props.value).toBe("102.");
    act(() => inputs(tree)[1].props.onChangeText("102.5"));
    expect(api.getValues("exercises.0.sets.0")).toMatchObject({reps: 0, weight: 102.5});
  });

  it.each([null, "circuit"] as const)("edits existing decimal weights in the shared %s editor", group_type => {
    const exercise = {...workoutExercise("row", ["reps", "weight"]), group_type};
    exercise.sets = [{id: "set", workout_exercise_id: "row", set_order: 1, is_max: 0, is_warmup: 0, reps: 8, weight: 135.75}];
    let api!: ReturnType<typeof useForm<CreateWorkoutForm>>;
    function Harness() {
      api = useForm<CreateWorkoutForm>({defaultValues: {exercises: [exercise]}});
      return <FormProvider {...api}><ExerciseCard exercise={exercise} exerciseOrder={0} /></FormProvider>;
    }
    const tree = mount(<Harness />);
    expect(inputs(tree)[1].props.value).toBe("135.75");
    act(() => inputs(tree)[0].props.onChangeText("2.5"));
    act(() => inputs(tree)[1].props.onChangeText("137."));
    expect(inputs(tree)[1].props.value).toBe("137.");
    act(() => inputs(tree)[1].props.onChangeText("137.25"));
    expect(api.getValues("exercises.0.sets.0")).toMatchObject({reps: 8, weight: 137.25});
  });

  it("lets the auto-fill button handle taps while the keyboard is open", () => {
    const {tree} = mountAutoFill([workoutExercise("row", ["reps", "weight"])]);
    const scroll = tree.root.find(node => Object.is(node.type, ScrollView));
    expect(scroll.props.keyboardShouldPersistTaps).toBe("handled");
  });

  it.each([[135.75, 138.25, 140.75], [22.25, 11.125, 0]])("uses the latest values from %s on one press without blur", (start, middle, end) => {
    const {tree, api} = mountAutoFill([workoutExercise("row", ["reps", "weight"])]);
    act(() => inputs(tree)[2].props.onChangeText(String(start)));
    act(() => inputs(tree)[3].props.onChangeText("140.7"));
    act(() => inputs(tree)[3].props.onChangeText(String(end)));
    press(tree, "Generate Sets");
    expect(api.getValues("exercises.0.sets").map(set => set.weight)).toEqual([start, middle, end]);
    act(() => inputs(tree)[5].props.onChangeText("22."));
    expect(inputs(tree)[5].props.value).toBe("22.");
    act(() => inputs(tree)[5].props.onChangeText("22.5"));
    expect(api.getValues("exercises.0.sets.0.weight")).toBe(22.5);
  });

  it.each(["superset", "compound_set"] as const)("replaces aligned %s sets with an empty ending weight", style => {
    const exercises = ["first", "second"].map(id => ({
      ...workoutExercise(id, ["reps", "weight"]), group_type: style, group_id: "pair",
    }));
    const {tree, api} = mountAutoFill(exercises, style);
    const expectPair = (count: number, weight: number) => {
      const pair = api.getValues("exercises");
      expect(pair.map(ex => ex.id)).toEqual(["first", "second"]);
      for (const exercise of pair) {
        expect(exercise.sets).toHaveLength(count);
        exercise.sets.forEach((set, index) => {
          expect(set).toMatchObject({workout_exercise_id: exercise.id, set_order: index + 1, reps: 10, weight});
        });
      }
      expect(new Set(pair.flatMap(ex => ex.sets.map(set => set.id))).size).toBe(count * 2);
    };
    act(() => inputs(tree)[2].props.onChangeText("22.5"));
    press(tree, "Generate Sets");
    expectPair(3, 22.5);
    act(() => inputs(tree)[2].props.onChangeText("22.75"));
    press(tree, "Regenerate");
    expectPair(3, 22.75);
    act(() => inputs(tree)[0].props.onChangeText("5"));
    press(tree, "Regenerate");
    expectPair(5, 22.75);
  });

  it("displays zero only for weight while keeping all four creator values numeric", () => {
    const exercise = workoutExercise("first", metrics);
    const zeros = { reps: 0, weight: 0, time: 0, distance: 0 };
    exercise.sets = [{ id: "set", workout_exercise_id: exercise.id, is_warmup: 0, is_max: 0, set_order: 1, ...zeros }];
    const { tree, api } = mountAdd([exercise], () =>
      <SetCardCreator exerciseIndex={0} setIndex={0} validUnits={metrics} />);
    expect(inputs(tree).map(input => input.props.value)).toEqual(["", "0", "", ""]);
    expect(api.getValues("exercises.0.sets.0")).toMatchObject(zeros);
  });

  it.each(cases)("renders only supported creator inputs: $label", ({ units }) => {
    const exercise = workoutExercise("first", units);
    exercise.sets = [{ id: "set", workout_exercise_id: exercise.id, is_warmup: 0, is_max: 0, set_order: 1 }];
    const { tree } = mountAdd([exercise], () => <SetCardCreator exerciseIndex={0} setIndex={0} validUnits={units ?? []} />);
    const labels = tree.root.findAll(node => Object.is(node.type, Text) && metrics.some(unit => unit.toUpperCase() === node.props.children));
    expect(labels.map(node => node.props.children)).toEqual((units ?? []).map(unit => unit.toUpperCase()));
    expect(inputs(tree)).toHaveLength((units ?? []).length);
  });

  it.each(cases)("adds and renders paired manual sets through real nested arrays: $label", ({ units }) => {
    const { tree, api } = mountAdd([workoutExercise("first", units), workoutExercise("second", ["time", "distance"])], (methods, fields) =>
      <ManualSetField control={methods.control} exerciseFields={fields} />);
    press(tree, "Add Set");
    expect(tree.root.findAll(node => Object.is(node.type, NestedExerciseSetArray))).toHaveLength(2);
    const exercises = api.getValues("exercises");
    expect(exercises.map(ex => supported(ex.sets[0]))).toEqual([metrics.filter(unit => units?.includes(unit)), ["time", "distance"]]);
    const cards = tree.root.findAll(node => Object.is(node.type, SetCardCreator));
    expect(cards.map(card => card.props.validUnits)).toEqual([units ?? [], ["time", "distance"]]);
    expect(cards.map(card => inputs(card).length)).toEqual([(units ?? []).length, 2]);
    expect(exercises.map(ex => ex.sets[0].workout_exercise_id)).toEqual(["first", "second"]);
  });

  it("filters stale metrics on save without mutating the source form", () => {
    const exercise = workoutExercise("first", ["time"]);
    exercise.sets = [{ id: "set", workout_exercise_id: "first", set_order: 1, is_max: 0, is_warmup: 0, reps: 8, weight: 100, time: 30 }];
    const append = jest.fn();
    const { tree, api } = mountAdd([exercise], () => <AddExerciseButton setModalVisible={() => {}} appendExercise={append} />);
    press(tree, "Add exercise(s)");
    expect(append).toHaveBeenCalledTimes(1);
    expect(append.mock.calls[0][0].sets[0]).toMatchObject({ reps: undefined, weight: undefined, time: 30 });
    expect(api.getValues("exercises.0.sets.0")).toMatchObject({ reps: 8, weight: 100, time: 30 });
  });

  it("confirms unchanged selected exercises with updated units and filters unsupported saved values", () => {
    mockLibrary.push(libraryExercise("first", ["reps", "time"]), libraryExercise("other", ["time"]));
    const first = workoutExercise("first", ["reps", "weight"]);
    first.group_type = "superset";
    first.group_id = "group";
    first.sets = [{ id: "set", workout_exercise_id: "first", reps: 8, weight: 100, set_order: 1, is_warmup: 0, is_max: 0 }];
    const other = workoutExercise("other", ["time"]);
    other.group_type = "superset";
    other.group_id = "group";
    other.sets = [{ id: "other-set", workout_exercise_id: "other", time: 42, set_order: 1, is_warmup: 0, is_max: 0 }];
    const append = jest.fn();
    const { tree, api } = mountAdd([first, other], (_, fields, replace) => <>
      <ExerciseLibraryModal selectedLoggingStyle="superset" replace={replace} workoutId="workout" exerciseCount={0} />
      <AddExerciseButton setModalVisible={() => {}} appendExercise={append} />
    </>);
    press(tree, "Choose Exercise");
    press(tree, "first");
    press(tree, "other");
    press(tree, "Confirm");
    expect(api.getValues("exercises.0.validUnits")).toEqual(["reps", "time"]);
    expect(api.getValues("exercises.1.sets")).toEqual(other.sets);
    press(tree, "Add exercise(s)");
    expect(append.mock.calls[0][0].sets[0]).toMatchObject({ reps: 8, weight: undefined });
    expect(append.mock.calls[1][0].sets).toEqual(other.sets);
    expect(other.sets[0].time).toBe(42);
  });

  it("offers only catalog combinations in the Create Workout strength picker and applies a replacement's single option", () => {
    const multi = libraryExercise("row", ["reps"]);
    multi.unitCombinations = [["reps"], ["time", "distance"]];
    mockLibrary.push(multi, libraryExercise("hold", ["time"]), libraryExercise("unknown", undefined));
    const {tree, api} = mountAdd([], (methods, fields, replace) => <>
      <ExerciseLibraryModal selectedLoggingStyle="regular" replace={replace} workoutId="workout" exerciseCount={0} />
      {fields.length > 0 && <ManualSetField control={methods.control} exerciseFields={fields} />}
    </>);
    press(tree, "Choose Exercise");
    press(tree, "unknown");
    press(tree, "Confirm");
    expect(api.getValues("exercises")).toEqual([]);
    press(tree, "row");
    const options = () => tree.root.findAllByProps({accessibilityRole: "radio"}).map(node => node.props.accessibilityLabel);
    expect(options()).toEqual(["row: reps", "row: time + distance"]);
    press(tree, "Confirm");
    expect(api.getValues("exercises")).toEqual([]);
    press(tree, "time + distance");
    press(tree, "Confirm");
    expect(api.getValues("exercises.0.validUnits")).toEqual(["time", "distance"]);
    press(tree, "Add Set");
    const before = api.getValues("exercises.0.sets");
    press(tree, "Choose Exercise");
    press(tree, "row");
    expect(tree.root.findByProps({accessibilityLabel: "row: time + distance"}).props.accessibilityState.checked).toBe(true);
    press(tree, "Confirm");
    expect(api.getValues("exercises.0.sets")).toEqual(before);
    press(tree, "Choose Exercise");
    press(tree, "hold");
    expect(options()).toEqual([]);
    press(tree, "Confirm");
    expect(api.getValues("exercises.0")).toMatchObject({exercise_id: "hold", validUnits: ["time"], sets: []});
  });

  it("requires an explicit permitted combination when adding a multi-option circuit exercise", () => {
    const multi = libraryExercise("circuit", ["reps"]);
    multi.unitCombinations = [["reps", "weight"], ["time"]];
    mockLibrary.push(multi);
    const append = jest.fn();
    const tree = mount(<CircuitExercisePicker append={append} workoutId="workout" roundNumber={3} exerciseCount={0} />);
    press(tree, "Exercise(s)");
    press(tree, "circuit");
    const confirm = tree.root.findAll(node => Object.is(node.type, Pressable) && typeof node.props.disabled === "boolean").at(-1)!;
    expect(confirm.props.disabled).toBe(true);
    press(tree, "time");
    act(() => confirm.props.onPress());
    expect(append.mock.calls[0][0]).toMatchObject({validUnits: ["time"], group_type: "circuit", round_number: 3, sets: []});
  });

  it("auto-fills supported members with distinct IDs and correct parent ownership", () => {
    const { tree, api } = mountAutoFill([workoutExercise("first", ["reps", "weight"]), workoutExercise("second", ["time"])], "superset");
    press(tree, "Generate Sets");
    const [first, second] = api.getValues("exercises");
    expect(first.sets[0].reps).toBe(10);
    expect(second.sets[0].reps).toBeUndefined();
    expect(second.sets[0].weight).toBeUndefined();
    expect(second.sets[0].workout_exercise_id).toBe("second");
    expect(first.sets[0].id).not.toBe(second.sets[0].id);
  });

  it.each(cases)("starts a circuit exercise with no sets and preserves its tracking units: $label", ({ units }) => {
    mockLibrary.push(libraryExercise("circuit", units));
    const append = jest.fn();
    const tree = mount(<CircuitExercisePicker append={append} workoutId="workout" roundNumber={1} exerciseCount={0} />);
    press(tree, "Exercise(s)");
    press(tree, "circuit");
    const confirm = tree.root.findAll(node => Object.is(node.type, Pressable)).find(node => typeof node.props.disabled === "boolean");
    expect(confirm?.props.disabled).toBe(!units?.length);
    act(() => confirm!.props.onPress());
    if (!units?.length) {
      expect(append).not.toHaveBeenCalled();
      return;
    }
    expect(append).toHaveBeenCalledTimes(1);
    const result: WorkoutExercise = append.mock.calls[0][0];
    expect(result.validUnits).toEqual(units ?? []);
    expect(result.sets).toEqual([]);
  });

  it("adds a Strength exercise without sets through the exercise picker and submit button", () => {
    mockLibrary.push(libraryExercise("row", ["reps", "weight"]));
    const append = jest.fn();
    const {tree} = mountAdd([], (_methods, _fields, replace) => <>
      <ExerciseLibraryModal selectedLoggingStyle="regular" replace={replace} workoutId="workout" exerciseCount={0} />
      <AddExerciseButton setModalVisible={() => {}} appendExercise={append} />
    </>);
    press(tree, "Choose Exercise");
    press(tree, "row");
    press(tree, "Confirm");
    press(tree, "Add exercise(s)");
    expect(append).toHaveBeenCalledWith(expect.objectContaining({exercise_id: "row", validUnits: ["reps", "weight"], sets: []}));
  });

  it.each([null, "circuit"] as const)("adds a set later and deletes the final set without deleting a %s exercise", groupType => {
    const exercise = {...workoutExercise("row", ["time", "distance"]), group_type: groupType,
      ...(groupType && {group_id: "round", circuit_id: "round", round_number: 3})};
    let api!: ReturnType<typeof useForm<CreateWorkoutForm>>;
    function Harness() {
      api = useForm<CreateWorkoutForm>({defaultValues: {exercises: [exercise]}});
      return <FormProvider {...api}><ExerciseCard exercise={exercise} exerciseOrder={0} /></FormProvider>;
    }
    const tree = mount(<Harness />);
    expect(tree.root.findAllByType(SetCardEditor)).toHaveLength(0);
    press(tree, "+ Add Set");
    const [set] = api.getValues("exercises.0.sets")!;
    expect(set).toMatchObject({workout_exercise_id: "row", set_order: 1, time: 0, distance: 0});
    expect(supported(set)).toEqual(["time", "distance"]);
    act(() => tree.root.findByProps({accessibilityLabel: "Remove set 1"}).props.onPress());
    expect(api.getValues("exercises")).toEqual([exercise]);
  });

  it("edits only distance/time and clears stale weight when units change", () => {
    let api!: ReturnType<typeof useForm<CreateWorkoutForm>>;
    const exercise = workoutExercise("first", ["weight", "time"]);
    exercise.sets = [{ id: "set", workout_exercise_id: "first", set_order: 1, is_max: 0, is_warmup: 0, weight: 100, time: 30 }];
    function Harness() {
      api = useForm<CreateWorkoutForm>({ defaultValues: { exercises: [exercise] } });
      const [units, setUnits] = React.useState<ValidUnit[]>(exercise.validUnits);
      return <FormProvider {...api}>
        <Pressable onPress={() => { api.setValue("exercises.0.validUnits", ["time", "distance"]); setUnits(["time", "distance"]); }}><Text>Change units</Text></Pressable>
        <ExerciseCard exercise={{ ...exercise, validUnits: units }} exerciseOrder={0} />
      </FormProvider>;
    }
    const tree = mount(<Harness />);
    press(tree, "Change units");
    expect(api.getValues("exercises.0.sets.0.weight")).toBeUndefined();
    expect(api.getValues("exercises.0.sets.0.time")).toBe(30);
    const editor = tree.root.find(node => Object.is(node.type, SetCardEditor));
    expect(inputs(editor)).toHaveLength(2);
    act(() => { inputs(editor)[0].props.onChangeText("4.5"); inputs(editor)[1].props.onChangeText("60"); });
    expect(api.getValues("exercises.0.sets.0")).toMatchObject({ distance: 4.5, time: 60, weight: undefined });
  });

  it("renumbers sets in the workout editor after deleting a middle set and appending another", () => {
    const exercise = workoutExercise("first", ["reps", "weight"]);
    exercise.sets = [1, 2, 3].map(order => ({
      id: `set-${order}`, workout_exercise_id: exercise.id, set_order: order, reps: order * 5, weight: order * 10,
      is_warmup: order === 1 ? 1 : 0, is_max: order === 3 ? 1 : 0,
    }));
    let api!: ReturnType<typeof useForm<CreateWorkoutForm>>;
    function Harness() {
      api = useForm<CreateWorkoutForm>({defaultValues: {exercises: [exercise]}});
      return <FormProvider {...api}><ExerciseCard exercise={exercise} exerciseOrder={0} /></FormProvider>;
    }
    const tree = mount(<Harness />);
    act(() => tree.root.findByProps({accessibilityLabel: "Remove set 2"}).props.onPress());
    press(tree, "+ Add Set");
    expect(api.getValues("exercises.0.sets")).toMatchObject([
      {id: "set-1", set_order: 1, reps: 5, weight: 10, is_warmup: 1, is_max: 0},
      {id: "set-3", set_order: 2, reps: 15, weight: 30, is_warmup: 0, is_max: 1},
      {set_order: 3, reps: 0, weight: 0, is_warmup: 0, is_max: 0},
    ]);
  });

  it("renumbers both manual set lists when deleting a paired set in Create Workout", () => {
    const {tree, api} = mountAdd([workoutExercise("first", ["reps"]), workoutExercise("second", ["time"])], (methods, fields) =>
      <ManualSetField control={methods.control} exerciseFields={fields} />);
    for (let index = 0; index < 3; index++) press(tree, "Add Set");
    const before = api.getValues("exercises").map(exercise => exercise.sets[2].id);
    act(() => tree.root.findAllByType(SetCardCreator).find(card => card.props.setIndex === 1)!.props.onRemove());
    press(tree, "Add Set");
    const sets = api.getValues("exercises").map(exercise => exercise.sets);
    expect(sets.map(list => list.map(set => set.set_order))).toEqual([[1, 2, 3], [1, 2, 3]]);
    expect(sets.map(list => list[1].id)).toEqual(before);
    expect(sets.map(list => supported(list[1]))).toEqual([["reps"], ["time"]]);
  });
});
