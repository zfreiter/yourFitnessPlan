import {createRequire} from "module";
import {validateWorkoutTemplateContent} from "@/utils/workoutTemplateValidation";
import {MissingTemplateExercisesError, templateToCreateWorkoutForm} from "@/utils/workoutTemplates";
const {runInNewContext} = createRequire(__filename)("node:vm");
const {main, expression} = require("../../scripts/template-library-fixtures.cjs");

let context: any, service: any, saved: Map<string, any>;
const getExercises = jest.fn();
beforeEach(() => {
  saved = new Map();
  service = {
    create: jest.fn(async (owner: string, input: any) => {
      validateWorkoutTemplateContent(JSON.parse(JSON.stringify(input.content)));
      const row = {...input, id: `disposable-${saved.size}`, revision: 1, userId: owner}; saved.set(row.id, row); return row;
    }),
    get: jest.fn(async (_owner: string, id: string) => saved.get(id)),
    delete: jest.fn(async (_owner: string, id: string) => { saved.delete(id); }),
  };
  const modules = new Map([
    [1, {verboseName: "node_modules/react-native/index.js", isInitialized: true}],
    [2, {verboseName: "lib/supabaseClient.ts", isInitialized: true}],
    [3, {verboseName: "services/workoutTemplateService.ts", isInitialized: true}],
    [4, {verboseName: "services/exerciseService.ts", isInitialized: true}],
  ]);
  context = {__DEV__: true, __r: Object.assign((id: number) => {
    if (id === 1) return {Platform: {OS: "android"}};
    if (id === 2) return {supabase: {auth: {storageKey: "local-session", storage: {getItem: async () => JSON.stringify({user: {id: "test-owner"}, expires_at: Date.now() / 1000 + 600})}}}};
    if (id === 4) return {exerciseService: {getExercises}};
    return {workoutTemplateService: service};
  }, {getModules: () => modules})};
});
async function executeSource(source: string, resultGlobal: string) {
  evaluate(source);
  for (let count = 0; count < 100 && context[resultGlobal]?.state === "running"; count++) await Promise.resolve();
  return context[resultGlobal];
}
const execute = (cleanup = false, owner = "test-owner") =>
  executeSource(expression(owner, cleanup), "__templateLibraryFixtures");
function evaluate(source: string) { return runInNewContext(`(function(){${source}})()`, context); }

it("seeds valid strength/cardio/circuit templates exclusively through the service", async () => {
  expect((await execute()).state).toBe("completed");
  expect(service.create.mock.calls.map((call: any) => call[1].content.workoutType)).toEqual(["strength", "cardio", "circuit"]);
  expect(service.create.mock.calls.every((call: any) => call[0] === "test-owner")).toBe(true);
  expect(saved.size).toBe(3);
  expect([...saved.values()].every(row => row.name.includes(" Library "))).toBe(true);
});
it("seeds usable Create Workout fixtures and one fixture with missing catalog IDs", async () => {
  getExercises.mockResolvedValueOnce([
    {id: "first", name: "First movement", types: ["strength"], validUnits: ["reps", "weight"]},
    {id: "second", name: "Second movement", types: ["strength"], validUnits: ["reps"]},
  ]);
  expect((await main(["--seed-create-workout", "test-owner"], executeSource)).state).toBe("completed");
  const [strength, cardio, circuit, missing] = [...saved.values()].map(row => row.content);
  expect([...saved.values()].every(row => row.name.includes(" Create Workout "))).toBe(true);
  expect(strength.exercises.map((exercise: any) => [exercise.exercise_id, exercise.group_type])).toEqual([
    ["first", "superset"], ["second", "superset"], ["first", "compound_set"], ["second", "compound_set"],
  ]);
  expect(cardio.cardio_entries[0].intervals).toHaveLength(1);
  expect(circuit.circuit_rounds).toHaveLength(2);
  expect(missing.exercises.every((exercise: any) => exercise.exercise_id === null)).toBe(true);
  let nextId = 0;
  const options = {
    destinationWorkoutId: "draft",
    scheduledDatetime: "2040-01-01T06:45",
    availableExerciseIds: new Set(["first", "second"]),
    createId: () => `new-${++nextId}`,
  };
  for (const [type, content] of [["strength", strength], ["cardio", cardio], ["circuit", circuit]]) {
    expect(templateToCreateWorkoutForm(JSON.parse(JSON.stringify(content)), options).workoutType).toBe(type);
  }
  expect(() => templateToCreateWorkoutForm(JSON.parse(JSON.stringify(missing)), options)).toThrow(MissingTemplateExercisesError);
  expect((await execute(true)).state).toBe("completed");
  expect(saved.size).toBe(0);
});
it("cleans up only manifest IDs through revision-protected service deletion", async () => {
  await execute(); saved.set("unrelated-real-record", {revision: 1});
  expect((await execute(true)).state).toBe("completed");
  expect(service.delete).toHaveBeenCalledTimes(3);
  expect(service.delete).toHaveBeenCalledWith("test-owner", "disposable-0", 1);
  expect(saved.has("unrelated-real-record")).toBe(true);
});
it("requires the explicitly specified authenticated test account", async () => {
  expect((await execute(false, "different-owner")).state).toBe("failed");
  expect(service.create).not.toHaveBeenCalled(); expect(service.delete).not.toHaveBeenCalled();
});
it("refuses production execution before resolving modules", () => {
  context.__DEV__ = false; expect(() => evaluate(expression("test-owner", false))).toThrow("development runtime required");
  expect(service.create).not.toHaveBeenCalled();
});
it("preserves the fixture manifest when another account requests cleanup", async () => {
  const report = await execute();
  expect(() => evaluate(expression("other", true))).toThrow("another account");
  expect(context.__templateLibraryFixtures).toBe(report); expect(service.delete).not.toHaveBeenCalled();
});
it("refuses automatic cleanup of changed fixtures without replacing their newer revision", async () => {
  await execute(); saved.get("disposable-0").revision = 2;
  expect((await execute(true)).state).toBe("failed"); expect(service.delete).not.toHaveBeenCalled();
  expect(context.__templateLibraryFixtures.rows).toHaveLength(3);
});
it("does not seed twice or discard a partial fixture manifest", async () => {
  await execute();
  expect(() => evaluate(expression("test-owner", false))).toThrow("Clean up the previous fixtures");
  expect(service.create).toHaveBeenCalledTimes(3);
});
it("status inspection executes no fixture mutation", async () => {
  const run = jest.fn().mockResolvedValue({state: "inspected"}); await main(["--status"], run);
  expect(run.mock.calls[0][0]).not.toContain("service.create"); expect(service.create).not.toHaveBeenCalled();
});
