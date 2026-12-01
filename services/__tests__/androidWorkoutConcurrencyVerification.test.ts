import { createRequire } from "module";
import { SCHEMA_STATEMENTS } from "../schema";
import { getDB } from "../database";
import { workoutService } from "../workoutService";
import { buildWorkoutChanges } from "@/utils/workoutChangeUtils";
import { WorkoutConflictError } from "@/utils/workoutBaseline";
import { Workout } from "@/types/interfaces/types";

const verify = require('../../scripts/workout-concurrency-verification.cjs');
const start = require('../../scripts/android-workout-concurrency-fixture.cjs');
const {main, assertCompleted} = require('../../scripts/verify-android-workout-concurrency.cjs');
const {DatabaseSync} = createRequire(__filename)('node:sqlite');

jest.mock('../database', () => ({getDB: jest.fn()}));
jest.mock('expo-crypto', () => ({randomUUID: () => require('crypto').randomUUID()}));
jest.mock('@react-native-community/netinfo', () => ({fetch: jest.fn().mockResolvedValue({isConnected: true})}));
const mockThrown: Error[] = [];
jest.mock('../localTransaction', () => ({withLocalTransaction: async (task: any) => {
  const {withLocalTransaction} = jest.requireActual('../localTransaction');
  return withLocalTransaction(async (tx: any) => {
    try { return await task(tx); }
    catch (error) { mockThrown.push(error as Error); throw error; }
  });
}}));

let sqlite: any, db: any, deps: any;
const fixture = (id: string, owner = 'test-account'): Workout => ({
  id, user_id: owner, name: `Disposable ${id}`, workoutType: 'strength', scheduled_datetime: '2035-04-07T12:00:00.000Z', is_completed: 0, completed_at: null,
  exercises: [{id: `${id}-exercise`, workout_id: id, exercise_id: 'catalog', exercise_name: 'Fixture', exercise_order: 0, validUnits: ['reps', 'weight'],
    sets: [{id: `${id}-set`, workout_exercise_id: `${id}-exercise`, reps: 12, weight: 20, set_order: 1, is_warmup: 0, is_max: 0}]}],
  cardio_entries: [], circuit_rounds: [],
});
beforeEach(async () => {
  mockThrown.length = 0;
  sqlite = new DatabaseSync(':memory:');
  SCHEMA_STATEMENTS.forEach(sql => sqlite.exec(sql));
  sqlite.exec("PRAGMA foreign_keys=ON; INSERT INTO profiles (id) VALUES ('test-account'),('foreign-fixture'); INSERT INTO exercises (id,name) VALUES ('catalog','Fixture');");
  sqlite.exec("INSERT INTO exercise_unit_combinations (exercise_id,unit_combination) VALUES ('catalog','reps||weight');");
  let inTransaction = false;
  db = {
    runAsync: async (sql: string, args: any[] = []) => sqlite.prepare(sql).run(...args),
    getFirstAsync: async (sql: string, args: any[] = []) => sqlite.prepare(sql).get(...args) ?? null,
    getAllAsync: async (sql: string, args: any[] = []) => sqlite.prepare(sql).all(...args),
    isInTransactionAsync: async () => inTransaction,
    withExclusiveTransactionAsync: async (task: any) => {
      sqlite.exec('BEGIN EXCLUSIVE'); inTransaction = true;
      try { await task(db); sqlite.exec('COMMIT'); }
      catch (error) { sqlite.exec('ROLLBACK'); throw error; }
      finally { inTransaction = false; }
    },
  };
  jest.mocked(getDB).mockResolvedValue(db);
  deps = {workouts: workoutService, buildWorkoutChanges, WorkoutConflictError, db, ownerId: 'test-account', otherOwnerId: 'foreign-fixture', fixture,
    checkAccount: jest.fn().mockResolvedValue(undefined), record: jest.fn(),
    observe: () => ({conflicts: mockThrown.filter(error => error instanceof WorkoutConflictError).length,
      lastConflict: [...mockThrown].reverse().find(error => error instanceof WorkoutConflictError)}),
  };
});
afterEach(() => sqlite.close());

it('executes the Android scenario assertions against production transactions, SQL, conflicts, and ownership', async () => {
  const result = await verify(deps);
  expect(deps.record).toHaveBeenCalledTimes(5);
  expect(result.queueCount).toBe(13);
  expect(mockThrown.filter(error => error instanceof WorkoutConflictError)).toHaveLength(2);
  expect(mockThrown).toHaveLength(4);
  expect(await db.isInTransactionAsync()).toBe(false);
  expect((await workoutService.getWorkoutById('test-account', 'child'))?.exercises[0].sets[0]).toMatchObject({reps: 17, weight: 41.25});
});

it('refuses to count a returned error as proof of a transaction-level throw', async () => {
  deps.observe = () => ({conflicts: 0, lastConflict: null});
  await expect(verify(deps)).rejects.toThrow('transaction did not throw');
});

it('fails verification if a rejected update appends even one queue operation', async () => {
  deps.workouts = {...workoutService, updateWorkout: async (...args: Parameters<typeof workoutService.updateWorkout>) => {
    const result = await workoutService.updateWorkout(...args);
    if (result.conflict) await db.runAsync("INSERT INTO sync_queue (user_id,table_name,record_id,operation,data) VALUES ('test-account','workouts','parent','update','{}')");
    return result;
  }};
  await expect(verify(deps)).rejects.toThrow('changed domain, lifecycle, metadata, or sync queue');
});

it('aborts before creating a fixture if the account preflight fails', async () => {
  deps.checkAccount.mockRejectedValueOnce(new Error('Session changed'));
  await expect(verify(deps)).rejects.toThrow('Session changed');
  expect(await db.getAllAsync('SELECT * FROM workouts')).toEqual([]);
});

describe('development entry and runner safety', () => {
  const runtime = globalThis as any;
  let previous: Record<string, any>;
  beforeEach(() => {
    previous = Object.fromEntries(['__DEV__', '__r', '__androidWorkoutConcurrencyVerification'].map(key =>
      [key, {present: Object.prototype.hasOwnProperty.call(runtime, key), value: runtime[key]}]));
  });
  afterEach(() => {
    for (const [key, original] of Object.entries(previous)) {
      if (original.present) runtime[key] = original.value;
      else delete runtime[key];
    }
  });
  it('rejects production before resolving modules or replacing results', () => {
    runtime.__DEV__ = false;
    const getModules = jest.fn();
    runtime.__r = Object.assign(() => {}, {getModules});
    const existing = runtime.__androidWorkoutConcurrencyVerification = {state: 'preserved'};
    expect(() => start(new Map(), verify)).toThrow('development runtime required');
    expect(getModules).not.toHaveBeenCalled();
    expect(runtime.__androidWorkoutConcurrencyVerification).toBe(existing);
    expect(() => require('../../scripts/android-workout-concurrency-entry.js')).toThrow('development-only');
  });
  it('rejects duplicate invocation after a host timeout without disturbing the running task', () => {
    runtime.__DEV__ = true;
    runtime.__r = jest.fn();
    const existing = runtime.__androidWorkoutConcurrencyVerification = {state: 'running'};
    expect(() => start(new Map(), verify)).toThrow('already running');
    expect(runtime.__androidWorkoutConcurrencyVerification).toBe(existing);
  });
  it('does not download or start another fixture for --status', async () => {
    const fetch = jest.fn(), run = jest.fn().mockResolvedValue({state: 'inspected', report: {state: 'running'}});
    const verifyDevice = jest.fn();
    const args = ['--device', 'emulator-5560', '--avd', 'WorkoutVerification-Test',
      '--metro-port', '8090', '--target', 'disposable-1', '--owner', '11111111-1111-4111-8111-111111111111'];
    expect(await main([...args, '--status'], {run, fetch, verifyDevice})).toEqual({state: 'inspected', report: {state: 'running'}});
    expect(fetch).not.toHaveBeenCalled();
    expect(run).toHaveBeenCalledWith(expect.any(String), '__androidWorkoutConcurrencyQuery', expect.objectContaining({
      serial: 'emulator-5560', origin: 'http://127.0.0.1:8090', targetId: 'disposable-1',
    }));
    expect(verifyDevice).toHaveBeenCalledTimes(1);
    await expect(main(['--status'], {run, fetch, verifyDevice})).rejects.toThrow('Require explicit');
  });
  it.each([{state: 'running'}, {state: 'failed'}, {state: 'completed', results: [], cleanup: {}}])('does not claim Android passed for an incomplete report: %j', result => {
    expect(() => assertCompleted(result)).toThrow('did not pass all invariants');
  });
});
