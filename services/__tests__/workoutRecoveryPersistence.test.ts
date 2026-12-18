import {createRequire} from "module";
import {SCHEMA_STATEMENTS} from "../schema";
import {getDB} from "../database";
import {workoutService} from "../workoutService";
import {syncService} from "../syncService";
import {WorkoutRecoveryStore, cloneWorkout, reconcileRecovery} from "../workoutRecovery";
import {buildWorkoutChanges} from "@/utils/workoutChangeUtils";
import {recoveryFixture} from "@/test-utils/workoutRecoveryFixture";

jest.mock("../database", () => ({getDB: jest.fn()}));
jest.mock("expo-crypto", () => ({randomUUID: () => require("crypto").randomUUID()}));
jest.mock("@react-native-community/netinfo", () => ({fetch: jest.fn().mockResolvedValue({isConnected: true})}));
const {DatabaseSync} = createRequire(__filename)("node:sqlite");
let sqlite: any, db: any;
beforeEach(() => {
  sqlite = new DatabaseSync(":memory:"); SCHEMA_STATEMENTS.forEach(sql => sqlite.exec(sql));
  sqlite.exec("PRAGMA foreign_keys=ON; INSERT INTO profiles (id) VALUES ('user'); INSERT INTO exercises (id,name) VALUES ('catalog','Fixture');");
  sqlite.exec("INSERT INTO exercise_unit_combinations (exercise_id,unit_combination) VALUES ('catalog','reps||weight||time||distance'),('catalog','reps');");
  db = {
    runAsync: async (sql: string, args: any[] = []) => sqlite.prepare(sql).run(...args),
    getFirstAsync: async (sql: string, args: any[] = []) => sqlite.prepare(sql).get(...args) ?? null,
    getAllAsync: async (sql: string, args: any[] = []) => sqlite.prepare(sql).all(...args),
    withExclusiveTransactionAsync: async (task: any) => {
      sqlite.exec("BEGIN EXCLUSIVE");
      try { await task(db); sqlite.exec("COMMIT"); }
      catch (error) { sqlite.exec("ROLLBACK"); throw error; }
    },
  };
  jest.mocked(getDB).mockResolvedValue(db);
});
afterEach(() => { sqlite.close(); jest.restoreAllMocks(); });

it.each(["strength", "cardio", "circuit", "open"] as const)("reconciles a real SQLite %s commit with inserted children and production normalizations", async type => {
  const created = await workoutService.insertWorkout(recoveryFixture(type), "user");
  expect(created.success).toBe(true);
  const baseline = created.data!, submitted = cloneWorkout(baseline);
  submitted.name = "  Saved name  "; submitted.description = "  Saved notes  ";
  submitted.scheduled_datetime = "2036-05-06 12:35";
  submitted.is_completed = 1; submitted.completed_at = "2036-05-06T13:35:00.000Z";
  submitted.exercises[0].sets[0].reps = 22;
  submitted.exercises[0].sets[0].weight = 135.75;
  submitted.exercises[0].sets[0].is_warmup = 0; submitted.exercises[0].sets[0].is_max = 1;
  submitted.exercises.push({id: "inserted", workout_id: "workout", exercise_id: "catalog", exercise_name: "New exercise", exercise_order: submitted.exercises.length,
    validUnits: ["reps"], group_type: "circuit", group_id: "inserted-round", circuit_id: "inserted-round", round_number: 2,
    sets: [{id: "inserted-set", workout_exercise_id: "inserted", reps: 9, set_order: 1, is_warmup: 0, is_max: 0}]});
  submitted.circuit_rounds.push({id: "inserted-round", workout_id: "workout", round_number: 2, rest_after_round: 45});
  submitted.cardio_entries.push({id: "inserted-cardio", workout_id: "workout", activity: "run", mode: "intervals", entry_order: 2, is_finisher: 0,
    intervals: [2, 1].map(order => ({id: `inserted-interval-${order}`, cardio_entry_id: "inserted-cardio", interval_order: order, work_duration: 20}))});
  const data = new Map<string, string>(), storage = {getItem: async (key: string) => data.get(key) ?? null, setItem: async (key: string, value: string) => { data.set(key, value); }};
  const writer = new WorkoutRecoveryStore(storage).acquire("user", "workout")!; await writer.load(); await writer.submit(baseline, submitted);
  // Storage alone never modifies the committed workout or completion state.
  expect((await workoutService.getWorkoutById("user", "workout"))?.is_completed).toBe(0);
  const remote = jest.spyOn(syncService, "sync"), refresh = jest.spyOn(syncService, "refreshWorkouts");
  const result = await workoutService.updateWorkout("user", "workout", buildWorkoutChanges(baseline, submitted), baseline);
  expect(result.success).toBe(true); expect(result.data).toBeTruthy();
  const queueBefore = await db.getAllAsync("SELECT * FROM sync_queue ORDER BY id");
  // Simulate process death after commit, before acknowledgment or cleanup.
  const restarted = new WorkoutRecoveryStore(storage).acquire("user", "workout")!;
  const recovered = reconcileRecovery((await restarted.load())!, result.data!);
  expect(recovered).toEqual({values: result.data, cleared: true});
  expect(recovered?.values.exercises[0].sets[0].weight).toBe(135.75);
  expect(await db.getAllAsync("SELECT * FROM sync_queue ORDER BY id")).toEqual(queueBefore);
  expect(remote).not.toHaveBeenCalled(); expect(refresh).not.toHaveBeenCalled();
});
