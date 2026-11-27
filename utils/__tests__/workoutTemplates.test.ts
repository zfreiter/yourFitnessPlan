import type { Workout, CreateWorkoutForm } from "@/types/interfaces/types";
import type { TemplateCopyOptions } from "@/types/interfaces/workoutTemplate";
import { workoutToTemplateContent, templateToCreateWorkoutForm, MissingTemplateExercisesError, WorkoutTemplateCopyError } from "../workoutTemplates";
import { validateWorkoutTemplateContent, WorkoutTemplateValidationError } from "../workoutTemplateValidation";
import { buildExerciseMovementBlocks } from "../exerciseOrdering";
import { recoveryFixture } from "@/test-utils/workoutRecoveryFixture";

const clone = <T,>(value: T): T => JSON.parse(JSON.stringify(value));
function freeze<T>(value: T): T {
  if (value && typeof value === "object") { Object.values(value).forEach(freeze); Object.freeze(value); }
  return value;
}
function options(overrides: Partial<TemplateCopyOptions> = {}): TemplateCopyOptions {
  let sequence = 0;
  return {destinationWorkoutId: "destination", scheduledDatetime: "2038-09-10 06:45", availableExerciseIds: new Set(["catalog"]),
    createId: () => `fresh-${++sequence}`, ...overrides};
}
function template(type: "strength" | "cardio" | "circuit" = "strength") { return workoutToTemplateContent(recoveryFixture(type)); }
const entities = (form: CreateWorkoutForm) => [
  ...(form.exercises ?? []).flatMap(exercise => [exercise.id, ...exercise.sets.map(set => set.id)]),
  ...(form.circuit_rounds ?? []).map(round => round.id),
  ...(form.cardio_entries ?? []).flatMap(entry => [entry.id, ...entry.intervals.map(interval => interval.id)]),
];
function assertParents(form: CreateWorkoutForm) {
  form.exercises!.forEach(exercise => {
    expect(exercise.workout_id).toBe(form.id);
    exercise.sets.forEach(set => expect(set.workout_exercise_id).toBe(exercise.id));
  });
  form.circuit_rounds!.forEach(round => expect(round.workout_id).toBe(form.id));
  form.cardio_entries!.forEach(entry => {
    expect(entry.workout_id).toBe(form.id);
    entry.intervals.forEach(interval => expect(interval.cardio_entry_id).toBe(entry.id));
  });
}

it.each(["strength", "cardio", "circuit"] as const)("extracts a versioned, JSON-roundtrippable %s blueprint and creates a detached form", type => {
  const source = recoveryFixture(type); source.is_completed = 1; source.completed_at = "2035-04-07T13:00Z";
  const before = clone(source), content = workoutToTemplateContent(freeze(source));
  expect(content.version).toBe(1); expect(content.workoutType).toBe(type);
  expect(() => validateWorkoutTemplateContent(JSON.parse(JSON.stringify(content)))).not.toThrow();
  const form = templateToCreateWorkoutForm(freeze(content), options());
  expect(source).toEqual(before); expect(form.id).toBe("destination"); expect(form.scheduled_datetime).toBe("2038-09-10 06:45");
  expect(form).toMatchObject({name: source.name, description: source.description, duration: 35, workoutType: type,
    is_completed: 0, completed_at: null, perceived_effort: "easy"});
  expect(form.exercises).toHaveLength(source.exercises.length);
  expect(form.exercises![0]).toMatchObject({exercise_id: "catalog", exercise_name: "a", description: "Movement",
    validUnits: ["reps", "weight", "time", "distance"], musclesTargeted: ["legs"], equipment: ["barbell"]});
  expect(form.exercises![0].sets[0]).toMatchObject({reps: 8, weight: 42.5, time: 30, distance: 1.5, is_warmup: 1, is_max: 0});
  expect(form.cardio_entries![0]).toMatchObject({activity: "sprint", mode: "intervals", duration: 10, distance: 1.2,
    calories: 90, heart_rate_zone: "z4", heart_rate_avg: null, is_finisher: 1, notes: "Finisher"});
  expect(form.cardio_entries![0].intervals[0]).toMatchObject({work_duration: 30, rest_duration: 15, distance: 0.2, calories: 10, notes: "Fast"});
  expect(new Set(entities(form)).size).toBe(entities(form).length);
  expect(entities(form)).not.toContain(form.id); assertParents(form);
});

it("allowlists reusable fields and strips persisted identities, history, provenance, and form metadata", () => {
  const source: any = recoveryFixture();
  Object.assign(source, {created_at: "old", updated_at: "old", source_template_id: "old-template", revision: 99});
  Object.assign(source.exercises[0], {selected: true, user_id: "foreign", created_at: "old"});
  const content = workoutToTemplateContent(source);
  const forbidden = ["id", "user_id", "workout_id", "workout_exercise_id", "cardio_entry_id", "scheduled_datetime", "is_completed", "completed_at", "perceived_effort", "heart_rate_avg", "created_at", "updated_at", "selected", "source_template_id", "revision"];
  function inspect(value: unknown) {
    if (!value || typeof value !== "object") return;
    if (!Array.isArray(value)) expect(Object.keys(value).filter(key => forbidden.includes(key))).toEqual([]);
    Object.values(value).forEach(inspect);
  }
  inspect(content);
  expect(content.exercises[0].key).not.toBe(source.exercises[0].id);
  expect(content.exercises[0].sets[0].key).not.toBe(source.exercises[0].sets[0].id);
  expect((templateToCreateWorkoutForm(content, options()) as any).user_id).toBeUndefined();
});

it.each(["superset", "compound_set"] as const)("gives a copied %s pair one fresh shared group identity", group_type => {
  const source = recoveryFixture(); source.exercises.forEach(exercise => { exercise.group_type = group_type; });
  const content = workoutToTemplateContent(source), form = templateToCreateWorkoutForm(content, options());
  const [first, second] = form.exercises!;
  expect(first.group_id).toBe(second.group_id); expect(first.group_type).toBe(group_type);
  expect(first.group_id).not.toBe(source.exercises[0].group_id); expect(first.group_id).not.toBe(content.exercises[0].group_key);
  expect(entities(form)).not.toContain(first.group_id);
  expect(first.circuit_id).toBeNull(); expect(first.round_number).toBeNull();
  expect(buildExerciseMovementBlocks(form.exercises!)).toHaveLength(1);
});

it("remaps multiple circuits once each, retaining their counts, rest, notes, and exercise links", () => {
  const source = recoveryFixture("circuit"), extra = clone(source.exercises[0]);
  source.circuit_rounds.push({id: "second-round", workout_id: source.id, round_number: 5, rest_after_round: 0, notes: "Second circuit"});
  Object.assign(extra, {id: "third-exercise", group_id: "second-round", circuit_id: "second-round", round_number: 5, exercise_order: 2});
  extra.sets = [{...extra.sets[0], id: "third-set", workout_exercise_id: extra.id}]; source.exercises.push(extra);
  const form = templateToCreateWorkoutForm(workoutToTemplateContent(source), options());
  expect(form.circuit_rounds!.map(round => [round.round_number, round.rest_after_round, round.notes])).toEqual([[3, 60, "Round notes"], [5, 0, "Second circuit"]]);
  form.exercises!.forEach((exercise, index) => {
    const round = form.circuit_rounds![index < 2 ? 0 : 1];
    expect(exercise.group_id).toBe(round.id); expect(exercise.circuit_id).toBe(round.id); expect(exercise.round_number).toBe(round.round_number);
  });
  expect(form.circuit_rounds![0].id).not.toBe(form.circuit_rounds![1].id);
});

it("normalizes numeric positions without sorting away the form's visible array sequence", () => {
  const source = recoveryFixture(); source.exercises.reverse();
  source.exercises[0].sets = [
    {...source.exercises[0].sets[0], id: "set-visible-first", reps: 30, set_order: 99},
    {...source.exercises[0].sets[0], id: "set-visible-second", reps: 10, set_order: 2},
  ];
  const old = source.cardio_entries[0].intervals[0];
  source.cardio_entries[0].intervals = [{...old, id: "visible-first", interval_order: 99, work_duration: 90}, old];
  source.cardio_entries.unshift({id: "simple", workout_id: source.id, activity: "walk", mode: "simple", entry_order: 99, is_finisher: 0, intervals: []});
  const before = clone(source), content = workoutToTemplateContent(source), form = templateToCreateWorkoutForm(content, options());
  expect(form.exercises!.map(exercise => [exercise.exercise_name, exercise.exercise_order])).toEqual([["b", 0], ["a", 1]]);
  expect(form.exercises![0].sets.map(set => [set.reps, set.set_order])).toEqual([[30, 1], [10, 2]]);
  expect(form.cardio_entries!.map(entry => [entry.activity, entry.entry_order])).toEqual([["walk", 1], ["sprint", 2]]);
  expect(form.cardio_entries![1].intervals.map(interval => [interval.work_duration, interval.interval_order])).toEqual([[90, 1], [30, 2]]);
  expect(source).toEqual(before);
});

it("copies twice with independent identifiers and deeply independent arrays/objects", () => {
  const source = recoveryFixture(), content = workoutToTemplateContent(source), before = clone(content), opts = options();
  const first = templateToCreateWorkoutForm(content, opts), second = templateToCreateWorkoutForm(content, {...opts, destinationWorkoutId: "second-workout"});
  expect(entities(first).some(id => entities(second).includes(id))).toBe(false);
  expect(first.exercises![0].group_id).not.toBe(second.exercises![0].group_id);
  first.exercises![0].sets[0].weight = 999; first.exercises![0].validUnits.push("reps");
  first.exercises![0].musclesTargeted!.push("changed"); first.exercises![0].equipment!.push("changed");
  first.cardio_entries![0].intervals[0].notes = "Changed";
  expect(second.exercises![0].sets[0].weight).toBe(42.5);
  expect(second.exercises![0].validUnits).toEqual(["reps", "weight", "time", "distance"]);
  expect(second.cardio_entries![0].intervals[0].notes).toBe("Fast");
  expect(content).toEqual(before); expect(source.exercises[0].sets[0].weight).toBe(42.5);
  // Editing or deleting the source after extraction cannot change its snapshot.
  source.exercises.splice(0); expect(content.exercises).toHaveLength(2); expect(second.exercises).toHaveLength(2);
});

it("copies without requiring or adding workout ownership, scheduling, or a committed source", () => {
  const source: CreateWorkoutForm = {id: "new-form", name: "New", workoutType: "strength", scheduled_datetime: "invalid source date is not reusable", is_completed: 1};
  const content = workoutToTemplateContent(source), form = templateToCreateWorkoutForm(content, options({availableExerciseIds: new Set()}));
  expect(form).toMatchObject({name: "New", id: "destination", duration: 0, is_completed: 0});
  expect(form.exercises).toEqual([]); expect(form.cardio_entries).toEqual([]); expect(form.circuit_rounds).toEqual([]);
});

it("preserves zero, fractional, inactive-unit values and blank optionals without measurement conversions", () => {
  const source = recoveryFixture(); source.duration = 0; source.exercises[0].validUnits = ["reps"];
  Object.assign(source.exercises[0].sets[0], {reps: 0, weight: 0, time: 0.125, distance: null});
  Object.assign(source.cardio_entries[0], {duration: 0, distance: 0.25, calories: 0, heart_rate_avg: 170});
  const content = workoutToTemplateContent(source), form = templateToCreateWorkoutForm(content, options());
  expect(content.exercises[0].sets[0].distance).toBeNull();
  expect(form.exercises![0].sets[0]).toMatchObject({reps: 0, weight: 0, time: 0.125});
  expect(form.exercises![0].sets[0].distance).toBeUndefined();
  expect(form.cardio_entries![0]).toMatchObject({duration: 0, distance: 0.25, calories: 0, heart_rate_avg: null});
  expect(form.duration).toBe(0);
});

it.each([null, undefined, "missing-catalog"])("retains an unresolved catalog snapshot but refuses applying it: %s", catalogId => {
  const source = recoveryFixture(); (source.exercises[0] as any).exercise_id = catalogId;
  const content = workoutToTemplateContent(source), createId = jest.fn(() => "fresh");
  expect(content.exercises[0].exercise_name).toBe("a");
  try { templateToCreateWorkoutForm(content, options({createId})); throw new Error("Expected catalog failure"); }
  catch (error) {
    expect(error).toBeInstanceOf(MissingTemplateExercisesError);
    expect((error as MissingTemplateExercisesError).references).toEqual([{exerciseKey: content.exercises[0].key, catalogId: catalogId ?? null, exerciseName: "a"}]);
  }
  expect(createId).not.toHaveBeenCalled();
});

it("preserves repeated catalog references while generating independent exercise instances", () => {
  const form = templateToCreateWorkoutForm(template(), options());
  expect(form.exercises!.map(exercise => exercise.exercise_id)).toEqual(["catalog", "catalog"]);
  expect(form.exercises![0].id).not.toBe(form.exercises![1].id);
});

it.each(["run", "sprint", "bike", "row", "swim", "jump_rope", "hike", "walk"] as const)("copies a standalone %s cardio template without any catalog exercises", activity => {
  const source = recoveryFixture("cardio"); source.exercises = []; source.circuit_rounds = [];
  Object.assign(source.cardio_entries[0], {activity, mode: "simple", intervals: []});
  const form = templateToCreateWorkoutForm(workoutToTemplateContent(source), options({availableExerciseIds: new Set()}));
  expect(form.exercises).toEqual([]); expect(form.cardio_entries![0]).toMatchObject({activity, mode: "simple", intervals: []});
  assertParents(form);
});

it("allows an exercise-only blueprint without sets and a circuit with one complete member", () => {
  const strength = recoveryFixture(); strength.exercises.forEach(exercise => { exercise.sets = []; });
  expect(templateToCreateWorkoutForm(workoutToTemplateContent(strength), options()).exercises!.every(exercise => exercise.sets.length === 0)).toBe(true);
  const circuit = recoveryFixture("circuit"); circuit.exercises.pop();
  expect(templateToCreateWorkoutForm(workoutToTemplateContent(circuit), options()).exercises).toHaveLength(1);
});

it.each(["", "2038-02-30T12:00", "2038-01-01T25:00", "tomorrow"])("rejects invalid destination date without falling back to today: %s", scheduledDatetime => {
  const createId = jest.fn(() => "new");
  expect(() => templateToCreateWorkoutForm(template(), options({scheduledDatetime, createId}))).toThrow(WorkoutTemplateValidationError);
  expect(createId).not.toHaveBeenCalled();
});

it.each(["", " ", null, 1])("rejects invalid generated identifiers: %s", generated => {
  expect(() => templateToCreateWorkoutForm(template(), options({createId: () => generated as string}))).toThrow(WorkoutTemplateCopyError);
});
it.each(["same", "destination", "exercise:1", "group:1", "catalog"])("rejects duplicate or reserved generated identifiers: %s", generated => {
  expect(() => templateToCreateWorkoutForm(template(), options({createId: () => generated}))).toThrow(WorkoutTemplateCopyError);
});

describe("versioned payload validation", () => {
  it.each([undefined, 0, 2, "1", null])("rejects unsupported version %s without using an ID factory", version => {
    const content: any = clone(template()); content.version = version;
    const createId = jest.fn();
    expect(() => templateToCreateWorkoutForm(content, options({createId}))).toThrow(WorkoutTemplateValidationError);
    try { validateWorkoutTemplateContent(content); } catch (error) { expect((error as WorkoutTemplateValidationError).code).toBe("UNSUPPORTED_TEMPLATE_VERSION"); }
    expect(createId).not.toHaveBeenCalled();
  });
  const invalid: Array<[string, (content: any) => void]> = [
    ["blank name", c => { c.name = " "; }], ["unsupported workout type", c => { c.workoutType = "open"; }],
    ["owner metadata", c => { c.user_id = "foreign"; }], ["completion metadata", c => { c.is_completed = 1; }],
    ["array missing", c => { delete c.cardio_entries; }], ["array null", c => { c.exercises = null; }],
    ["sparse exercises", c => { delete c.exercises[0]; }], ["sparse nested sets", c => { delete c.exercises[0].sets[0]; }],
    ["duplicate exercise key", c => { c.exercises[1].key = c.exercises[0].key; }],
    ["duplicate set key across exercises", c => { c.exercises[1].sets[0].key = c.exercises[0].sets[0].key; }],
    ["cross-entity key collision", c => { c.cardio_entries[0].key = c.exercises[0].key; }],
    ["group/entity key collision", c => { c.cardio_entries[0].key = c.exercises[0].group_key; }],
    ["blank key", c => { c.exercises[0].key = ""; }], ["missing catalog field", c => { delete c.exercises[0].exercise_id; }],
    ["blank catalog reference", c => { c.exercises[0].exercise_id = ""; }], ["blank exercise name", c => { c.exercises[0].exercise_name = ""; }],
    ["unknown unit", c => { c.exercises[0].validUnits = ["calories"]; }], ["duplicate unit", c => { c.exercises[0].validUnits = ["reps", "reps"]; }],
    ["null units", c => { c.exercises[0].validUnits = null; }], ["bad equipment", c => { c.exercises[0].equipment = [{}]; }],
    ["bad muscles", c => { c.exercises[0].musclesTargeted = [1]; }], ["fractional order", c => { c.exercises[0].exercise_order = 0.5; }],
    ["contradictory exercise order", c => { c.exercises[0].exercise_order = 9; }], ["contradictory set order", c => { c.exercises[0].sets[0].set_order = 0; }],
    ["unknown group type", c => { c.exercises[0].group_type = "other"; }], ["pair missing member", c => { c.exercises.pop(); }],
    ["pair missing group", c => { c.exercises[0].group_key = null; }], ["pair mismatched types", c => { c.exercises[1].group_type = "compound_set"; }],
    ["pair with circuit link", c => { c.exercises[0].circuit_key = "unknown"; }], ["pair with repeat count", c => { c.exercises[0].round_number = 3; }],
    ["standalone with group", c => { c.exercises.forEach((e: any) => { e.group_type = null; }); }],
    ["both set type flags", c => { c.exercises[0].sets[0].is_max = 1; }], ["bad flag", c => { c.exercises[0].sets[0].is_warmup = true; }],
    ["negative reps", c => { c.exercises[0].sets[0].reps = -1; }], ["fractional reps", c => { c.exercises[0].sets[0].reps = 1.5; }],
    ["numeric string", c => { c.exercises[0].sets[0].weight = "42"; }], ["NaN", c => { c.exercises[0].sets[0].time = NaN; }],
    ["Infinity", c => { c.duration = Infinity; }], ["negative distance", c => { c.cardio_entries[0].distance = -1; }],
    ["bad activity", c => { c.cardio_entries[0].activity = "unknown"; }], ["bad cardio mode", c => { c.cardio_entries[0].mode = "unknown"; }],
    ["empty intervals", c => { c.cardio_entries[0].intervals = []; }], ["simple entry with intervals", c => { c.cardio_entries[0].mode = "simple"; }],
    ["recorded average heart rate", c => { c.cardio_entries[0].heart_rate_avg = 150; }], ["bad zone", c => { c.cardio_entries[0].heart_rate_zone = "z6"; }],
    ["bad finisher flag", c => { c.cardio_entries[0].is_finisher = 2; }], ["bad entry order", c => { c.cardio_entries[0].entry_order = 0; }],
    ["bad interval order", c => { c.cardio_entries[0].intervals[0].interval_order = 2; }], ["negative rest", c => { c.cardio_entries[0].intervals[0].rest_duration = -1; }],
    ["object notes", c => { c.cardio_entries[0].intervals[0].notes = {}; }], ["foreign set parent field", c => { c.exercises[0].sets[0].workout_exercise_id = "foreign"; }],
  ];
  it.each(invalid)("rejects malformed payload: %s", (_name, mutate) => {
    const content = clone(template()); mutate(content);
    expect(() => validateWorkoutTemplateContent(content)).toThrow(WorkoutTemplateValidationError);
    expect(() => templateToCreateWorkoutForm(content, options())).toThrow(WorkoutTemplateValidationError);
  });
  it.each([null, [], "{}", 1, new Date()])("rejects non-object payloads: %s", value => {
    expect(() => validateWorkoutTemplateContent(value)).toThrow(WorkoutTemplateValidationError);
  });
  it("rejects noncontiguous groups and groups with a third member", () => {
    const base: any = clone(template()), extra = {...clone(base.exercises[0]), key: "extra", sets: []};
    const triple = clone(base); triple.exercises.push({...extra, exercise_order: 2});
    expect(() => validateWorkoutTemplateContent(triple)).toThrow("exactly two");
    base.exercises.splice(1, 0, {...extra, group_key: null, group_type: null, circuit_key: null, round_number: null});
    base.exercises.forEach((e: any, index: number) => { e.exercise_order = index; });
    expect(() => validateWorkoutTemplateContent(base)).toThrow("Noncontiguous");
  });
  it.each([
    ["orphan circuit reference", (c: any) => { c.exercises[0].circuit_key = "missing"; }],
    ["missing metadata", (c: any) => { c.circuit_rounds = []; }],
    ["different repeat counts", (c: any) => { c.exercises[0].round_number = 4; }],
    ["zero rounds", (c: any) => { c.circuit_rounds[0].round_number = 0; }],
    ["fractional rounds", (c: any) => { c.circuit_rounds[0].round_number = 2.5; }],
    ["negative rest", (c: any) => { c.circuit_rounds[0].rest_after_round = -1; }],
    ["empty circuit", (c: any) => { c.exercises = []; }],
    ["duplicate circuit", (c: any) => { c.circuit_rounds.push(clone(c.circuit_rounds[0])); }],
  ] as const)("rejects malformed circuits: %s", (_name, mutate) => {
    const content = clone(template("circuit")); mutate(content);
    expect(() => validateWorkoutTemplateContent(content)).toThrow(WorkoutTemplateValidationError);
  });
});

describe("source workout validation", () => {
  it.each([
    ["foreign exercise", (w: Workout) => { w.exercises[0].workout_id = "foreign"; }],
    ["foreign set", (w: Workout) => { w.exercises[0].sets[0].workout_exercise_id = "foreign"; }],
    ["foreign cardio", (w: Workout) => { w.cardio_entries[0].workout_id = "foreign"; }],
    ["foreign interval", (w: Workout) => { w.cardio_entries[0].intervals[0].cardio_entry_id = "foreign"; }],
    ["duplicate exercise", (w: Workout) => { w.exercises[1].id = w.exercises[0].id; }],
    ["duplicate set across parents", (w: Workout) => { w.exercises[1].sets[0].id = w.exercises[0].sets[0].id; }],
    ["incomplete pair", (w: Workout) => { w.exercises.pop(); }],
    ["invalid order", (w: Workout) => { w.exercises[0].exercise_order = NaN; }],
  ] as const)("rejects invalid source graphs: %s", (_name, mutate) => {
    const source = recoveryFixture(); mutate(source);
    expect(() => workoutToTemplateContent(source)).toThrow(WorkoutTemplateValidationError);
  });
  it("rejects a circuit record from another workout", () => {
    const source = recoveryFixture("circuit"); source.circuit_rounds[0].workout_id = "foreign";
    expect(() => workoutToTemplateContent(source)).toThrow(WorkoutTemplateValidationError);
  });
  it("rejects unsupported open/unselected types and malformed source objects", () => {
    for (const source of [recoveryFixture("open"), {...recoveryFixture(), workoutType: "Select workout"}, null, {id: "a", exercises: "bad"}]) {
      expect(() => workoutToTemplateContent(source as Workout)).toThrow(WorkoutTemplateValidationError);
    }
  });
});
