import {createRequire} from "module";
import {mkdtempSync, unlinkSync, rmdirSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {SCHEMA_STATEMENTS} from "../schema";
import {getDB} from "../database";
import {initializeWorkoutTemplateSchema, WORKOUT_TEMPLATE_SCHEMA_KEY} from "../workoutTemplateSchema";
import {workoutTemplateService as service, WorkoutTemplateConflictError, WorkoutTemplateStoredDataError, WorkoutTemplatePersistenceError} from "../workoutTemplateService";
import {templateToCreateWorkoutForm, workoutToTemplateContent} from "@/utils/workoutTemplates";
import {recoveryFixture} from "@/test-utils/workoutRecoveryFixture";
import {WorkoutTemplateValidationError} from "@/utils/workoutTemplateValidation";
import {workoutService} from "../workoutService";
import {exerciseService} from "../exerciseService";
import {buildWorkoutChanges} from "@/utils/workoutChangeUtils";
import {syncService} from "../syncService";
import type {Workout} from "@/types/interfaces/types";
import {randomUUID} from "expo-crypto";
import type {AuthChangeEvent, SupabaseClient} from "@supabase/supabase-js";
import {workoutTemplateUploadRepository as uploads} from "../workoutTemplateUploadRepository";
import {subscribeTemplateLibraryChanges} from "../workoutTemplateLibraryChanges";
import {downloadWorkoutTemplates} from "../workoutTemplateDownloadService";
import {uploadPendingWorkoutTemplates} from "../workoutTemplateUploadService";
import {assertTemplateIdentityAvailable, getAcceptedTemplateBaseline, storeAcceptedTemplateBaseline, storeRemoteTemplateConflict} from "../workoutTemplateBaselineRepository";
import {withLocalTransaction} from "../localTransaction";
import type {AcceptedTemplateBaseline, RemoteTemplateConflictEvidence} from "@/types/interfaces/workoutTemplateBaseline";
import type {PreparedTemplateUpload, WorkoutTemplateUploadReceipt, WorkoutTemplateUploadRequest} from "@/types/interfaces/workoutTemplateUpload";

jest.mock("../database", () => ({getDB: jest.fn()}));
jest.mock("expo-crypto", () => ({randomUUID: () => require("crypto").randomUUID()}));
jest.mock("@react-native-community/netinfo", () => ({fetch: jest.fn()}));
const {DatabaseSync} = createRequire(__filename)("node:sqlite");
const verify = require("../../scripts/workout-template-persistence-verification.cjs");
let native: any, db: any;
function adapter(sqlite: any) {
  let tail = Promise.resolve();
  const result: any = {
    execAsync: async (sql: string) => sqlite.exec(sql),
    runAsync: async (sql: string, args: any[] = []) => { const r = sqlite.prepare(sql).run(...args); return {changes: Number(r.changes)}; },
    getFirstAsync: async (sql: string, args: any[] = []) => sqlite.prepare(sql).get(...args) ?? null,
    getAllAsync: async (sql: string, args: any[] = []) => sqlite.prepare(sql).all(...args),
    withExclusiveTransactionAsync: (task: any) => {
      const promise = tail.then(async () => {
        sqlite.exec("BEGIN EXCLUSIVE");
        try { await task(result); sqlite.exec("COMMIT"); }
        catch (error) { sqlite.exec("ROLLBACK"); throw error; }
      });
      tail = promise.catch(() => {}); return promise;
    },
  };
  return result;
}
beforeEach(() => {
  native = new DatabaseSync(":memory:"); native.exec("PRAGMA foreign_keys=ON"); SCHEMA_STATEMENTS.forEach(sql => native.exec(sql));
  db = adapter(native); jest.mocked(getDB).mockResolvedValue(db);
});
afterEach(() => { native.close(); jest.restoreAllMocks(); });
async function setup() {
  await initializeWorkoutTemplateSchema(db);
  await db.runAsync("INSERT INTO profiles (id) VALUES ('user'),('other')");
  await db.runAsync("INSERT INTO exercises (id,name) VALUES ('catalog','Movement')");
  await db.runAsync("INSERT INTO exercise_unit_combinations (exercise_id,unit_combination) VALUES ('catalog','reps||weight||time||distance')");
}
const input = () => ({name: "Template", content: workoutToTemplateContent(recoveryFixture())});
const snapshot = async () => [await db.getAllAsync("SELECT * FROM workout_templates ORDER BY id"), await db.getAllAsync("SELECT * FROM workout_template_outbox ORDER BY id")];

it("loads whole catalog combinations and rejects unsupported workout and template writes atomically", async () => {
  await setup();
  await db.execAsync(`INSERT INTO exercises (id,name) VALUES ('timed','Timed'),('broken','Broken'),('missing','Missing');
    INSERT INTO exercise_unit_combinations (exercise_id,unit_combination) VALUES
      ('timed','time'),('timed','time||distance'),('timed','distance+time'),
      ('broken','reps'),('broken','reps,weight');`);
  const catalog = new Map((await exerciseService.getExercises()).map(row => [row.id, row]));
  expect(catalog.get("timed")?.unitCombinations?.map(combo => [...combo].sort()))
    .toEqual(expect.arrayContaining([["time"], ["distance", "time"]]));
  expect(catalog.get("timed")?.unitCombinations).toHaveLength(2);
  expect(catalog.get("missing")?.unitCombinations).toEqual([]);
  expect(catalog.get("broken")?.unitCombinations).toEqual([]);

  const source = recoveryFixture();
  Object.assign(source.exercises[0], {exercise_id: "timed", validUnits: ["time", "distance"]});
  delete source.exercises[0].sets[0].reps;
  delete source.exercises[0].sets[0].weight;
  const validContent = workoutToTemplateContent(source);
  const stored = await service.create("user", {name: "Valid template", content: validContent});
  const workout = (await workoutService.insertWorkout(source, "user")).data!;
  expect(workout.exercises[0].validUnits).toEqual(["time", "distance"]);
  const before = await snapshot();
  const syncQueue = await db.getAllAsync("SELECT * FROM sync_queue ORDER BY id");

  for (const id of ["timed", "missing", "broken"]) {
    const content = {...validContent, exercises: validContent.exercises.map((exercise, index) =>
      index === 0 ? {...exercise, exercise_id: id, validUnits: ["distance"]} : exercise)};
    await expect(service.create("user", {name: "Invalid", content})).rejects.toThrow(/tracking/i);
    await expect(service.update("user", stored.id, stored.revision, {content})).rejects.toThrow(/tracking/i);
  }
  const badMetrics = {...validContent, exercises: validContent.exercises.map((exercise, index) => index === 0
    ? {...exercise, sets: exercise.sets.map(set => ({...set, weight: 20}))} : exercise)};
  await expect(service.update("user", stored.id, stored.revision, {content: badMetrics})).rejects.toThrow("outside the tracking combination");
  const edit: Workout = {...workout, exercises: workout.exercises.map((exercise, index) =>
    index === 0 ? {...exercise, validUnits: ["distance"]} : exercise)};
  expect(await workoutService.updateWorkout("user", workout.id, buildWorkoutChanges(workout, edit), workout)).toMatchObject({success: false});
  expect(await workoutService.getWorkoutById("user", workout.id)).toEqual(workout);
  expect(await db.getAllAsync("SELECT * FROM sync_queue ORDER BY id")).toEqual(syncQueue);
  expect(await snapshot()).toEqual(before);
});

it("creates templates from saved and edited workout values without changing the committed workout or its sync queue", async () => {
  await setup();
  const sync = jest.spyOn(syncService, "sync");
  const fixture = recoveryFixture("circuit");
  expect((await workoutService.insertWorkout(fixture, "user")).success).toBe(true);
  const before = (await workoutService.getWorkoutById("user", fixture.id))!;
  const queueBefore = await db.getAllAsync("SELECT * FROM sync_queue ORDER BY id");

  const saved = await service.create("user", {name: "Saved circuit", content: workoutToTemplateContent(before)});
  const edited = JSON.parse(JSON.stringify(before)) as Workout;
  edited.exercises[0].sets[0].reps = 23;
  edited.circuit_rounds[0].rest_after_round = 105;
  const dirty = await service.create("user", {name: "Edited circuit", content: workoutToTemplateContent(edited)});

  expect((await service.listForLibrary("user")).templates.map(row => row.id)).toEqual(expect.arrayContaining([saved.id, dirty.id]));
  expect((await service.get("user", saved.id))?.content.exercises[0].sets[0].reps).toBe(8);
  expect((await service.get("user", dirty.id))?.content.exercises[0].sets[0].reps).toBe(23);
  expect(dirty.content.circuit_rounds[0].rest_after_round).toBe(105);
  expect(await service.list("other")).toEqual([]);
  expect(await service.listOutbox("user")).toHaveLength(2);
  expect(await workoutService.getWorkoutById("user", fixture.id)).toEqual(before);
  expect(await db.getAllAsync("SELECT * FROM sync_queue ORDER BY id")).toEqual(queueBefore);
  expect(sync).not.toHaveBeenCalled();
});

it("rolls back both template and outbox if the session changes during the transaction", async () => {
  await setup();
  let current = true;
  const run = db.runAsync;
  db.runAsync = async (sql: string, args: unknown[]) => {
    const result = await run(sql, args);
    if (sql.includes("INSERT INTO workout_template_outbox")) current = false;
    return result;
  };
  await expect(service.create("user", input(), () => current)).rejects.toThrow("The active account changed");
  expect(await snapshot()).toEqual([[], []]);
  db.runAsync = run;
  await expect(service.create("other", input(), () => true)).resolves.toMatchObject({userId: "other", revision: 1});
  expect(await service.list("user")).toEqual([]);
  expect(await service.listOutbox("other")).toHaveLength(1);
});

it("stores scratch templates and their outbox records without creating workout data or syncing", async () => {
  await setup();
  const sync = jest.spyOn(syncService, "sync");
  const tables = ["workouts", "workout_exercises", "exercise_sets", "circuit_rounds", "cardio_entries", "cardio_intervals", "sync_queue"];
  const workoutRows = () => Promise.all(tables.map(table => db.getAllAsync(`SELECT * FROM ${table}`)));
  const before = await workoutRows();
  for (const type of ["strength", "cardio", "circuit"] as const) {
    const form = {...recoveryFixture(type), name: `Starting ${type}`, scheduled_datetime: ""};
    if (type !== "cardio") form.exercises[0].sets = [];
    const template = await service.create("user", {name: `Library ${type}`, content: workoutToTemplateContent(form)}, () => true);
    expect(template).toMatchObject({userId: "user", workoutType: type, revision: 1});
    expect(template.content).not.toHaveProperty("scheduled_datetime");
  }
  expect((await service.listForLibrary("user")).templates).toHaveLength(3);
  expect((await service.listForLibrary("other")).templates).toEqual([]);
  expect(await service.listOutbox("user")).toMatchObject([{operation: "create"}, {operation: "create"}, {operation: "create"}]);
  expect(await workoutRows()).toEqual(before);
  expect(sync).not.toHaveBeenCalled();
});

it.each(["strength", "circuit"] as const)("reopens and duplicates a %s template with a setless exercise", async type => {
  await setup();
  const form = recoveryFixture(type);
  form.exercises[0].sets = [];
  const content = workoutToTemplateContent(form);
  const template = await service.create("user", {name: "Original", content});
  const reopened = await service.get("user", template.id);
  const duplicate = await service.duplicate("user", template.id, template.revision);
  expect(reopened?.content).toEqual(duplicate.content);
  expect(duplicate.content.exercises[0]).toMatchObject({validUnits: form.exercises[0].validUnits, sets: []});
  expect(duplicate.content.exercises[1].sets).toEqual(content.exercises[1].sets);
  expect(await service.get("other", duplicate.id)).toBeNull();
});

it("atomically edits a template without changing an existing workout copied from its earlier revision", async () => {
  await setup();
  const row = await service.create("user", input());
  const form = templateToCreateWorkoutForm(row.content, {
    destinationWorkoutId: randomUUID(), scheduledDatetime: "2040-01-01T06:45",
    availableExerciseIds: new Set(["catalog"]), createId: randomUUID,
  });
  expect((await workoutService.insertWorkout({...form, user_id: "user"} as Workout, "user")).success).toBe(true);
  const workoutBefore = await workoutService.getWorkoutById("user", form.id);
  const queueBefore = await db.getAllAsync("SELECT * FROM sync_queue ORDER BY id");
  const sync = jest.spyOn(syncService, "sync");
  const refresh = jest.spyOn(syncService, "refreshWorkouts");
  const before = await snapshot();
  form.exercises![0].sets[0].reps = 25;
  const changes = {name: "Updated template", description: "New notes", content: workoutToTemplateContent(form)};
  await expect(service.update("other", row.id, row.revision, changes, () => true)).rejects.toMatchObject({code: "NOT_FOUND"});

  let current = true;
  const run = db.runAsync;
  db.runAsync = async (sql: string, args: unknown[]) => {
    const result = await run(sql, args);
    if (sql.includes("INSERT INTO workout_template_outbox")) current = false;
    return result;
  };
  await expect(service.update("user", row.id, row.revision, changes, () => current)).rejects.toThrow("The active account changed");
  expect(await snapshot()).toEqual(before);
  db.runAsync = run;

  await db.execAsync(`CREATE TRIGGER fail_template_update BEFORE INSERT ON workout_template_outbox
    BEGIN SELECT RAISE(ABORT, 'forced outbox failure'); END;`);
  await expect(service.update("user", row.id, row.revision, changes, () => true)).rejects.toThrow("forced outbox failure");
  expect(await snapshot()).toEqual(before);
  await db.execAsync("DROP TRIGGER fail_template_update");
  const updated = await service.update("user", row.id, row.revision, changes, () => true);
  expect(updated).toMatchObject({id: row.id, revision: 2, name: "Updated template"});
  expect(updated.content.exercises[0].sets[0].reps).toBe(25);
  await expect(service.update("user", row.id, row.revision, {name: "Stale editor"})).rejects.toBeInstanceOf(WorkoutTemplateConflictError);
  expect(await service.get("user", row.id)).toEqual(updated);
  const outbox = await service.listOutbox("user");
  expect(outbox.map(item => [item.operation, item.baseRevision, item.revision])).toEqual([["create", 0, 1], ["update", 1, 2]]);
  expect(await workoutService.getWorkoutById("user", form.id)).toEqual(workoutBefore);
  expect(workoutBefore?.exercises[0].sets[0].reps).toBe(8);
  expect(await db.getAllAsync("SELECT * FROM sync_queue ORDER BY id")).toEqual(queueBefore);
  expect(sync).not.toHaveBeenCalled();
  expect(refresh).not.toHaveBeenCalled();
});

it("executes the shared Android scenarios against production SQL and transactions", async () => {
  await db.runAsync("INSERT INTO exercises (id,name) VALUES ('fixture-catalog','Fixture exercise')");
  await db.runAsync("INSERT INTO exercise_unit_combinations (exercise_id,unit_combination) VALUES ('fixture-catalog','reps||weight')");
  const record = jest.fn();
  const result = await verify({db, service, initialize: initializeWorkoutTemplateSchema, ownerId: "user", otherOwnerId: "other", prefix: "node", ConflictError: WorkoutTemplateConflictError, StoredDataError: WorkoutTemplateStoredDataError, record});
  expect(record).toHaveBeenCalledTimes(9); expect(result.pendingOperations).toBe(5);
});

it("saves and deletes an independent workout without changing the source template or starting sync", async () => {
  await setup();
  const template = await service.create("user", {name: "Circuit plan", content: workoutToTemplateContent(recoveryFixture("circuit"))});
  const before = await snapshot();
  const queueBefore = await db.getAllAsync("SELECT * FROM sync_queue ORDER BY id");
  const sync = jest.spyOn(syncService, "sync");
  const form = templateToCreateWorkoutForm(template.content, {
    destinationWorkoutId: randomUUID(),
    scheduledDatetime: "2040-01-01T06:45",
    availableExerciseIds: new Set(["catalog"]),
    createId: randomUUID,
  });
  expect(await db.getAllAsync("SELECT id FROM workouts")).toEqual([]);
  expect(await db.getAllAsync("SELECT * FROM sync_queue ORDER BY id")).toEqual(queueBefore);

  form.exercises![0].sets[0].reps = 15;
  const workout = {...form, user_id: "user", name: "Edited workout"} as Workout;
  const result = await workoutService.insertWorkout(workout, "user");
  expect(result.success).toBe(true);
  expect(result.data).toMatchObject({id: form.id, name: "Edited workout", scheduled_datetime: form.scheduled_datetime});
  expect(result.data?.exercises[0].sets[0].reps).toBe(15);
  expect(result.data?.cardio_entries[0].intervals[0].work_duration).toBe(30);
  expect(await snapshot()).toEqual(before);
  expect((await workoutService.deleteWorkout("user", workout.id)).success).toBe(true);
  expect(await workoutService.getWorkoutById("user", workout.id)).toBeNull();
  expect(await snapshot()).toEqual(before);
  expect(sync).not.toHaveBeenCalled();
});

it.each(["strength", "cardio", "circuit"] as const)("roundtrips complete %s DTOs and immutable outbox history", async type => {
  await setup(); const content = workoutToTemplateContent(recoveryFixture(type));
  const row = await service.create("user", {name: "Library", content});
  expect((await service.get("user", row.id))?.content).toEqual(JSON.parse(JSON.stringify(content)));
  const changed = await service.update("user", row.id, 1, {description: "Metadata only"});
  expect(changed.content).toEqual(row.content); expect(changed.revision).toBe(2);
  const outbox = await service.listOutbox("user");
  expect(outbox.map(item => [item.baseRevision, item.revision])).toEqual([[0, 1], [1, 2]]);
  expect(outbox[0].envelope.template.description).toBeNull();
});

it("allows exactly one simultaneous update from a shared expected revision", async () => {
  await setup(); const row = await service.create("user", input());
  const results = await Promise.allSettled([service.update("user", row.id, 1, {name: "First"}), service.update("user", row.id, 1, {name: "Second"})]);
  expect(results[0].status).toBe("fulfilled"); expect(results[1].status).toBe("rejected");
  expect((results[1] as PromiseRejectedResult).reason).toBeInstanceOf(WorkoutTemplateConflictError);
  expect((await service.get("user", row.id))?.name).toBe("First"); expect(await service.listOutbox("user")).toHaveLength(2);
});

it("makes a simultaneous update/delete race atomic without losing the winning edit", async () => {
  await setup(); const row = await service.create("user", input());
  const results = await Promise.allSettled([service.update("user", row.id, 1, {name: "Winner"}), service.delete("user", row.id, 1)]);
  expect(results[0].status).toBe("fulfilled"); expect((results[1] as PromiseRejectedResult).reason).toBeInstanceOf(WorkoutTemplateConflictError);
  expect((await service.get("user", row.id))?.deletedAt).toBeNull(); expect(await service.listOutbox("user")).toHaveLength(2);
});

it("checks the revision after entering the existing exclusive transaction", async () => {
  await setup(); const row = await service.create("user", input()), original = db.withExclusiveTransactionAsync;
  db.withExclusiveTransactionAsync = async (task: any) => {
    await db.runAsync("UPDATE workout_templates SET revision=revision+1 WHERE id=?", [row.id]);
    return original(task);
  };
  const before = await service.listOutbox("user");
  await expect(service.update("user", row.id, 1, {name: "Stale"})).rejects.toBeInstanceOf(WorkoutTemplateConflictError);
  expect(await service.listOutbox("user")).toEqual(before);
});

it("snapshots caller input before the first asynchronous database access", async () => {
  await setup(); const original = input(); const creating = service.create("user", original);
  original.name = "Changed later"; (original.content as any).exercises[0].sets[0].reps = 99;
  const row = await creating; expect(row.name).toBe("Template"); expect(row.content.exercises[0].sets[0].reps).toBe(8);
  const patch = {name: "Submitted", content: {...row.content, name: "Submitted workout"}};
  const updating = service.update("user", row.id, 1, patch); patch.name = "Mutated"; patch.content.name = "Mutated";
  const updated = await updating; expect(updated.name).toBe("Submitted"); expect(updated.content.name).toBe("Submitted workout");
});

it.each([undefined, 0, -1, 1.5, NaN, Infinity])("requires an explicit safe expected revision: %s", async revision => {
  await setup(); const row = await service.create("user", input()), before = await snapshot();
  for (const run of [() => service.update("user", row.id, revision as number, {name: "Denied"}), () => service.delete("user", row.id, revision as number)]) {
    await expect(run()).rejects.toBeInstanceOf(WorkoutTemplatePersistenceError);
  }
  expect(await snapshot()).toEqual(before);
});

it("refuses owner spoofing, absent profiles and cross-account identity reuse", async () => {
  await setup(); const row = await service.create("other", input()), before = await snapshot();
  await expect(service.create("user", {...input(), user_id: "other"} as any)).rejects.toBeInstanceOf(WorkoutTemplatePersistenceError);
  await expect(service.create("missing-profile", input())).rejects.toBeInstanceOf(WorkoutTemplatePersistenceError);
  await expect(service.create("user", {...input(), id: row.id})).rejects.toMatchObject({code: "IDENTITY_EXISTS"});
  expect(await snapshot()).toEqual(before); expect(await service.get("user", row.id)).toBeNull();
  expect(await service.list("user", {includeDeleted: true})).toEqual([]); expect(await service.listOutbox("user")).toEqual([]);
});

it("enforces profile ownership even if the transaction connection has foreign keys disabled", async () => {
  await setup(); await db.execAsync("PRAGMA foreign_keys=OFF");
  await expect(service.create("missing", input())).rejects.toMatchObject({code: "NOT_FOUND"}); expect(await service.listOutbox("user")).toEqual([]);
});

it("rejects invalid content before JSON serialization could coerce NaN to blank", async () => {
  await setup(); const bad: any = input(); bad.content.exercises[0].sets[0].weight = NaN;
  await expect(service.create("user", bad)).rejects.toBeInstanceOf(WorkoutTemplateValidationError);
  expect(await snapshot()).toEqual([[], []]);
});

it("isolates malformed and unsupported records from valid owner templates without writing data", async () => {
  await setup();
  const valid = await service.create("user", {...input(), name: "Zulu"});
  const malformed = await service.create("user", {...input(), name: "Bravo"});
  const unsupported = await service.create("user", {...input(), name: "Charlie"});
  const first = await service.create("user", {...input(), name: "alpha"});
  const other = await service.create("other", input());
  await db.runAsync("UPDATE workout_templates SET content_json=? WHERE id=?", ["{private malformed data", malformed.id]);
  await db.runAsync("UPDATE workout_templates SET payload_version=?, content_json=? WHERE id=?", [
    2, JSON.stringify({...unsupported.content, version: 2}), unsupported.id,
  ]);
  const before = await snapshot();

  expect(await service.listForLibrary("user")).toEqual({templates: [first, valid], hasUnavailableTemplates: true});
  expect(await service.listForLibrary("other")).toEqual({templates: [other], hasUnavailableTemplates: false});
  await expect(service.get("user", malformed.id)).rejects.toBeInstanceOf(WorkoutTemplateStoredDataError);
  expect(await snapshot()).toEqual(before);

  // Simulate the stored data becoming compatible outside the library.
  await db.runAsync("UPDATE workout_templates SET content_json=? WHERE id=?", [JSON.stringify(malformed.content), malformed.id]);
  expect((await service.listForLibrary("user")).hasUnavailableTemplates).toBe(true);
  await db.runAsync("UPDATE workout_templates SET payload_version=?, content_json=? WHERE id=?", [
    unsupported.payloadVersion, JSON.stringify(unsupported.content), unsupported.id,
  ]);
  expect(await service.listForLibrary("user")).toEqual({
    templates: [first, malformed, unsupported, valid], hasUnavailableTemplates: false,
  });
});

it.each(["get", "list", "update", "duplicate", "delete"] as const)("preserves unsupported content during %s", async operation => {
  await setup(); const row = await service.create("user", input());
  await db.runAsync("UPDATE workout_templates SET payload_version=2,content_json=? WHERE id=?", [JSON.stringify({...row.content, version: 2}), row.id]);
  const before = await snapshot();
  const runs = {get: () => service.get("user", row.id), list: () => service.list("user"), update: () => service.update("user", row.id, 1, {name: "Denied"}), duplicate: () => service.duplicate("user", row.id, 1), delete: () => service.delete("user", row.id, 1)};
  await expect(runs[operation]()).rejects.toBeInstanceOf(WorkoutTemplateStoredDataError); expect(await snapshot()).toEqual(before);
});

it("rejects tampered outbox ownership without removing its durable evidence", async () => {
  await setup(); const row = await service.create("user", input()); const entry = (await service.listOutbox("user"))[0];
  await db.runAsync("UPDATE workout_template_outbox SET snapshot_json=? WHERE mutation_id=?", [JSON.stringify({...entry.envelope, template: {...row, userId: "other"}}), entry.mutationId]);
  const before = await snapshot(); await expect(service.listOutbox("user")).rejects.toBeInstanceOf(WorkoutTemplateStoredDataError); expect(await snapshot()).toEqual(before);
});

it("rejects an explicit null identity without creating a replacement identity", async () => {
  await setup();
  await expect(service.create("user", {...input(), id: null} as any)).rejects.toMatchObject({code: "INVALID_ARGUMENT"});
  expect(await snapshot()).toEqual([[], []]);
});

it.each(["missing-description", "empty-mutation", "extra-envelope-field"])("preserves malformed outbox evidence: %s", async kind => {
  await setup(); await service.create("user", input());
  const entry = (await service.listOutbox("user"))[0], envelope: any = entry.envelope;
  if (kind === "missing-description") delete envelope.template.description;
  if (kind === "empty-mutation") envelope.mutationId = "";
  if (kind === "extra-envelope-field") envelope.unrecognized = true;
  await db.runAsync("UPDATE workout_template_outbox SET snapshot_json=? WHERE id=?", [JSON.stringify(envelope), entry.id]);
  const before = await snapshot();
  await expect(service.listOutbox("user")).rejects.toBeInstanceOf(WorkoutTemplateStoredDataError);
  expect(await snapshot()).toEqual(before);
});

it("rolls back a partially failed schema upgrade and permits an idempotent retry", async () => {
  const original = db.withExclusiveTransactionAsync;
  db.withExclusiveTransactionAsync = (task: any) => original((tx: any) => task({...tx, execAsync: async (sql: string) => {
    if (sql.includes("CREATE TABLE IF NOT EXISTS workout_template_outbox")) throw new Error("Injected DDL failure");
    return tx.execAsync(sql);
  }}));
  await expect(initializeWorkoutTemplateSchema(db)).rejects.toThrow("Injected DDL");
  expect(await db.getFirstAsync("SELECT name FROM sqlite_master WHERE name='workout_templates'")).toBeNull();
  expect(await db.getFirstAsync("SELECT value FROM app_meta WHERE key=?", [WORKOUT_TEMPLATE_SCHEMA_KEY])).toBeNull();
  db.withExclusiveTransactionAsync = original; await initializeWorkoutTemplateSchema(db); await initializeWorkoutTemplateSchema(db);
  expect((await db.getFirstAsync("SELECT value FROM app_meta WHERE key=?", [WORKOUT_TEMPLATE_SCHEMA_KEY])).value).toBe("3");
});

it("refuses schema downgrade without modifying existing records or the marker", async () => {
  await setup(); await service.create("user", input()); const before = await snapshot();
  await db.runAsync("UPDATE app_meta SET value='99' WHERE key=?", [WORKOUT_TEMPLATE_SCHEMA_KEY]);
  await expect(initializeWorkoutTemplateSchema(db)).rejects.toThrow("Unsupported workout template database version");
  await expect(service.list("user")).rejects.toMatchObject({code: "SCHEMA_UNAVAILABLE"}); expect(await snapshot()).toEqual(before);
});

it("preserves templates and pending outbox entries when schema initialization runs again", async () => {
  await setup(); const row = await service.create("user", input()); await service.delete("user", row.id, 1); const before = await snapshot();
  await initializeWorkoutTemplateSchema(db); expect(await snapshot()).toEqual(before);
});

const currentSession = () => true;

async function createUploadFixture(ownerId = randomUUID()) {
  await db.runAsync("INSERT INTO profiles (id) VALUES (?)", [ownerId]);
  const template = await service.create(ownerId, input());
  const [entry] = await service.listOutbox(ownerId);
  return {ownerId, template, mutationId: entry.mutationId};
}

function uploadReceipt({request}: PreparedTemplateUpload): WorkoutTemplateUploadReceipt {
  return {
    version: 1, owner_id: request.p_expected_owner, template_id: request.p_template_id,
    mutation_id: request.p_mutation_id, operation: request.p_operation, accepted_revision_id: request.p_revision_id,
    server_revision: request.p_expected_server_revision + 1, accepted_at: "2030-01-01T00:00:00.000Z", replayed: false,
  };
}

async function useLegacyTemplateSchema(version: "1" | "2") {
  await db.execAsync(`DROP TABLE workout_template_baselines; DROP TABLE workout_template_remote_conflicts;
    ALTER TABLE workout_template_outbox DROP COLUMN base_revision_id`);
  if (version === "1") await db.execAsync("DROP TABLE workout_template_uploads");
  await db.runAsync("UPDATE app_meta SET value=? WHERE key=?", [version, WORKOUT_TEMPLATE_SCHEMA_KEY]);
}

async function legacyRows() {
  const [templates, outbox] = await snapshot();
  return [templates, outbox.map(({base_revision_id, ...row}: Record<string, unknown>) => row)];
}

it("upgrades a populated v1 database atomically and preserves existing rows", async () => {
  await setup();
  const {ownerId, template, mutationId} = await createUploadFixture();
  await service.delete(ownerId, template.id, 1);
  await useLegacyTemplateSchema("1");
  const before = await snapshot();
  await db.execAsync(`CREATE TRIGGER fail_template_schema_marker BEFORE UPDATE ON app_meta
    WHEN NEW.key='workout-template-schema-version' BEGIN SELECT RAISE(ABORT, 'marker failed'); END;`);
  await expect(initializeWorkoutTemplateSchema(db)).rejects.toThrow("marker failed");
  expect(await db.getFirstAsync("SELECT name FROM sqlite_master WHERE name='workout_template_uploads'")).toBeNull();
  expect(await db.getFirstAsync("SELECT name FROM sqlite_master WHERE name='workout_template_baselines'")).toBeNull();
  expect((await db.getFirstAsync("SELECT value FROM app_meta WHERE key=?", [WORKOUT_TEMPLATE_SCHEMA_KEY])).value).toBe("1");
  expect(await snapshot()).toEqual(before);
  await db.execAsync("DROP TRIGGER fail_template_schema_marker");
  await initializeWorkoutTemplateSchema(db);
  await initializeWorkoutTemplateSchema(db);
  expect(await legacyRows()).toEqual(before);
  expect(await uploads.listChainHeads(ownerId)).toEqual([{status: "eligible", mutationId, templateId: template.id}]);
});

it("backfills only validated acknowledged v2 receipts and preserves malformed evidence", async () => {
  await setup();
  const fixtures = await Promise.all([createUploadFixture(), createUploadFixture(), createUploadFixture(), createUploadFixture()]);
  for (const {ownerId, mutationId} of fixtures) {
    const prepared = await uploads.prepare(ownerId, mutationId, currentSession);
    await uploads.acknowledge(ownerId, mutationId, prepared.attempt, uploadReceipt(prepared), currentSession);
  }
  await db.runAsync("UPDATE workout_template_uploads SET receipt_json='malformed' WHERE mutation_id=?", [fixtures[1].mutationId]);
  await db.runAsync("UPDATE workout_template_outbox SET state='in_flight' WHERE mutation_id=?", [fixtures[2].mutationId]);
  await db.runAsync("UPDATE workout_template_uploads SET request_json='{}' WHERE mutation_id=?", [fixtures[3].mutationId]);
  await useLegacyTemplateSchema("2");
  const before = await legacyRows();
  const uploadRows = await db.getAllAsync("SELECT * FROM workout_template_uploads ORDER BY mutation_id");
  await initializeWorkoutTemplateSchema(db);
  expect(await legacyRows()).toEqual(before);
  expect(await db.getAllAsync("SELECT * FROM workout_template_uploads ORDER BY mutation_id")).toEqual(uploadRows);
  const [valid, ...invalid] = fixtures;
  expect(await getAcceptedTemplateBaseline(db, valid.ownerId, valid.template.id)).toMatchObject({
    source: "upload", localRevision: 1, localRevisionId: valid.template.revisionId, serverRevision: 1,
    acceptedRevisionId: valid.template.revisionId,
  });
  for (const fixture of invalid) expect(await getAcceptedTemplateBaseline(db, fixture.ownerId, fixture.template.id)).toBeNull();
});

async function createPullBaseline() {
  const {ownerId, template, mutationId} = await createUploadFixture();
  // Model a clean imported row without calling a downloader.
  await db.runAsync("DELETE FROM workout_template_outbox WHERE mutation_id=?", [mutationId]);
  const baseline: AcceptedTemplateBaseline = {ownerId, templateId: template.id, localRevision: 1,
    localRevisionId: template.revisionId, serverRevision: 7, acceptedRevisionId: randomUUID(), source: "pull"};
  await withLocalTransaction(tx => storeAcceptedTemplateBaseline(tx, baseline));
  return {ownerId, template, baseline};
}

it.each(["update", "delete"] as const)("uses an exact pull baseline for the first local %s and advances it on acknowledgment", async operation => {
  await setup();
  const {ownerId, template, baseline} = await createPullBaseline();
  const changed = operation === "update" ? await service.update(ownerId, template.id, 1, {name: "Local edit"})
    : await service.delete(ownerId, template.id, 1);
  const [entry] = await service.listOutbox(ownerId);
  const prepared = await uploads.prepare(ownerId, entry.mutationId, currentSession);
  expect(prepared.request).toMatchObject({p_expected_server_revision: 7, p_expected_predecessor_id: baseline.acceptedRevisionId});
  await uploads.acknowledge(ownerId, entry.mutationId, prepared.attempt, uploadReceipt(prepared), currentSession);
  expect(await getAcceptedTemplateBaseline(db, ownerId, template.id)).toMatchObject({source: "upload", localRevision: 2,
    localRevisionId: changed.revisionId, serverRevision: 8, acceptedRevisionId: changed.revisionId});
});

it.each(["local_revision", "local_revision_id"])("blocks a pull baseline with a mismatched %s", async column => {
  await setup();
  const {ownerId, template} = await createPullBaseline();
  await service.update(ownerId, template.id, 1, {name: "Local edit"});
  const [entry] = await service.listOutbox(ownerId);
  await db.runAsync(`UPDATE workout_template_baselines SET ${column}=? WHERE user_id=?`, [column === "local_revision" ? 2 : randomUUID(), ownerId]);
  expect(await uploads.listChainHeads(ownerId)).toMatchObject([{status: "blocked", reason: "missing_predecessor"}]);
  await expect(uploads.prepare(ownerId, entry.mutationId, currentSession)).rejects.toMatchObject({reason: "missing_predecessor"});
  expect(await db.getFirstAsync("SELECT * FROM workout_template_uploads")).toBeNull();
});

it("blocks cross-owner UUID aliases and keeps conflict evidence separate and owner-scoped", async () => {
  await setup();
  const {ownerId, template, baseline} = await createPullBaseline();
  const other = randomUUID();
  await db.runAsync("INSERT INTO profiles(id) VALUES (?)", [other]);
  expect(await getAcceptedTemplateBaseline(db, other, template.id)).toBeNull();
  const conflict: RemoteTemplateConflictEvidence = {ownerId, templateId: template.id, serverRevision: 9,
    acceptedRevisionId: randomUUID(), name: template.name, description: template.description, content: template.content,
    createdAt: template.createdAt, updatedAt: template.updatedAt, deletedAt: null, reason: "revision_mismatch"};
  await expect(withLocalTransaction(tx => storeRemoteTemplateConflict(tx, other, conflict))).rejects.toThrow("Invalid remote");
  await expect(withLocalTransaction(tx => storeRemoteTemplateConflict(tx, ownerId, conflict))).resolves.toBe(true);
  await expect(withLocalTransaction(tx => storeRemoteTemplateConflict(tx, ownerId, {...conflict, serverRevision: 8}))).resolves.toBe(false);
  expect(await getAcceptedTemplateBaseline(db, ownerId, template.id)).toEqual(baseline);
  await service.create(other, {...input(), id: template.id.toUpperCase()});
  await expect(assertTemplateIdentityAvailable(db, ownerId, template.id)).rejects.toThrow("another owner");
  expect(await uploads.listChainHeads(other)).toMatchObject([{status: "blocked", reason: "owner_collision"}]);
  await expect(withLocalTransaction(tx => storeRemoteTemplateConflict(tx, ownerId, {...conflict, serverRevision: 10})))
    .rejects.toThrow("another owner");
  expect(await db.getFirstAsync("SELECT user_id, server_revision FROM workout_template_remote_conflicts")).toEqual({user_id: ownerId, server_revision: 9});
  expect(await service.get(ownerId, template.id)).toEqual(template);
});

it("rolls back acknowledgment and its receipt if the baseline write fails", async () => {
  await setup();
  const {ownerId, template, mutationId} = await createUploadFixture();
  const prepared = await uploads.prepare(ownerId, mutationId, currentSession);
  await db.execAsync("CREATE TRIGGER reject_baseline BEFORE INSERT ON workout_template_baselines BEGIN SELECT RAISE(ABORT, 'baseline failed'); END");
  await expect(uploads.acknowledge(ownerId, mutationId, prepared.attempt, uploadReceipt(prepared), currentSession)).rejects.toThrow("baseline failed");
  expect(await getAcceptedTemplateBaseline(db, ownerId, template.id)).toBeNull();
  expect(await service.listOutbox(ownerId, "in_flight")).toHaveLength(1);
  expect(await db.getFirstAsync("SELECT request_json, receipt_json FROM workout_template_uploads")).toEqual({
    request_json: JSON.stringify(prepared.request), receipt_json: null,
  });
});

it("acknowledges exact receipts in order and preserves a newer saved tombstone", async () => {
  await setup();
  const {ownerId, template, mutationId} = await createUploadFixture();
  const updated = await service.update(ownerId, template.id, 1, {name: "Later local edit"});
  const updatedAgain = await service.update(ownerId, template.id, 2, {name: "Second local edit"});
  const tombstone = await service.delete(ownerId, template.id, 3);
  const [, update, secondUpdate, deletion] = await service.listOutbox(ownerId);
  expect(await uploads.listChainHeads(ownerId)).toEqual([{status: "eligible", mutationId, templateId: template.id}]);
  await expect(uploads.prepare(ownerId, update.mutationId, currentSession)).rejects.toThrow("chain head");
  await expect(uploads.prepare(randomUUID(), mutationId, currentSession)).rejects.toThrow("chain head");

  const create = await uploads.prepare(ownerId, mutationId, currentSession);
  expect(create.request).toMatchObject({p_expected_server_revision: 0, p_expected_predecessor_id: null, p_document: {name: template.name}});
  const receipt = uploadReceipt(create);
  for (const mismatch of [
    {version: 2}, {owner_id: randomUUID()}, {mutation_id: randomUUID()}, {template_id: randomUUID()},
    {operation: "delete"}, {accepted_revision_id: randomUUID()}, {server_revision: 2}, {accepted_at: "invalid"}, {replayed: "false"},
  ]) {
    await expect(uploads.acknowledge(ownerId, mutationId, create.attempt, {...receipt, ...mismatch}, currentSession))
      .rejects.toThrow("does not match");
  }
  expect(await service.listOutbox(ownerId, "acknowledged")).toEqual([]);
  await expect(uploads.acknowledge(ownerId, mutationId, create.attempt, receipt, currentSession)).resolves.toEqual({
    localRevision: 1, localRevisionId: template.revisionId, serverRevision: 1,
  });

  const preparedUpdate = await uploads.prepare(ownerId, update.mutationId, currentSession);
  expect(preparedUpdate.request).toMatchObject({p_expected_server_revision: 1, p_expected_predecessor_id: template.revisionId,
    p_document: {name: updated.name}});
  await expect(uploads.prepare(ownerId, secondUpdate.mutationId, currentSession)).rejects.toThrow("chain head");
  await uploads.acknowledge(ownerId, update.mutationId, preparedUpdate.attempt, uploadReceipt(preparedUpdate), currentSession);
  const preparedSecondUpdate = await uploads.prepare(ownerId, secondUpdate.mutationId, currentSession);
  expect(preparedSecondUpdate.request).toMatchObject({p_expected_server_revision: 2, p_expected_predecessor_id: updated.revisionId,
    p_document: {name: updatedAgain.name}});
  await expect(uploads.prepare(ownerId, deletion.mutationId, currentSession)).rejects.toThrow("chain head");
  await uploads.acknowledge(ownerId, secondUpdate.mutationId, preparedSecondUpdate.attempt, uploadReceipt(preparedSecondUpdate), currentSession);
  const preparedDelete = await uploads.prepare(ownerId, deletion.mutationId, currentSession);
  expect(preparedDelete.request).toMatchObject({p_expected_server_revision: 3, p_expected_predecessor_id: updatedAgain.revisionId, p_document: null});
  await uploads.acknowledge(ownerId, deletion.mutationId, preparedDelete.attempt, uploadReceipt(preparedDelete), currentSession);
  expect(await uploads.listChainHeads(ownerId)).toEqual([]);
  expect(await service.get(ownerId, template.id, {includeDeleted: true})).toEqual(tombstone);
  expect(await db.getAllAsync(`SELECT accepted_server_revision FROM workout_template_uploads
    JOIN workout_template_outbox USING(mutation_id) ORDER BY revision`)).toEqual([1, 2, 3, 4].map(accepted_server_revision => ({accepted_server_revision})));
});

it("reopens an interrupted request from SQLite and rejects completion from an earlier attempt", async () => {
  await setup();
  const {ownerId, mutationId} = await createUploadFixture();
  const prepared = await uploads.prepare(ownerId, mutationId, currentSession);
  const directory = mkdtempSync(join(tmpdir(), "template-upload-restart-"));
  const file = join(directory, "restart.sqlite");
  native.prepare("VACUUM INTO ?").run(file);
  const reopened = new DatabaseSync(file);
  try {
    reopened.exec("PRAGMA foreign_keys=ON");
    jest.mocked(getDB).mockResolvedValue(adapter(reopened));
    const replay = await uploads.prepare(ownerId, mutationId, currentSession);
    expect(replay).toEqual({attempt: 2, request: prepared.request});
    await expect(uploads.recordFailure(ownerId, mutationId, prepared.attempt, "conflict", currentSession)).rejects.toThrow("no longer current");
    await expect(uploads.acknowledge(ownerId, mutationId, prepared.attempt, uploadReceipt(prepared), currentSession)).rejects.toThrow("no longer current");
    await uploads.acknowledge(ownerId, mutationId, replay.attempt, {...uploadReceipt(replay), replayed: true}, currentSession);
    expect(await uploads.listChainHeads(ownerId)).toEqual([]);
  } finally {
    jest.mocked(getDB).mockResolvedValue(db);
    reopened.close();
    unlinkSync(file);
    rmdirSync(directory);
  }
});

it("keeps a frozen request through retries and blocks only the conflicted template chain", async () => {
  await setup();
  const {ownerId, template, mutationId} = await createUploadFixture();
  await service.update(ownerId, template.id, 1, {name: "Later edit"});
  const independent = await service.create(ownerId, input());
  const [, later, next] = await service.listOutbox(ownerId);
  const first = await uploads.prepare(ownerId, mutationId, currentSession);
  await uploads.recordFailure(ownerId, mutationId, first.attempt, "retryable", currentSession);
  expect(await service.listOutbox(ownerId)).toHaveLength(3);
  const retry = await uploads.prepare(ownerId, mutationId, currentSession);
  expect(retry).toEqual({attempt: 2, request: first.request});
  await uploads.recordFailure(ownerId, mutationId, retry.attempt, "conflict", currentSession);
  expect(await uploads.listChainHeads(ownerId)).toEqual([
    {status: "blocked", reason: "conflict", mutationId, templateId: template.id},
    {status: "eligible", mutationId: next.mutationId, templateId: independent.id},
  ]);
  await expect(uploads.prepare(ownerId, later.mutationId, currentSession)).rejects.toThrow("chain head");
  await expect(uploads.prepare(ownerId, mutationId, currentSession)).rejects.toMatchObject({reason: "conflict"});
  expect(await db.getFirstAsync("SELECT last_failure, request_json FROM workout_template_uploads WHERE mutation_id=?", [mutationId]))
    .toMatchObject({last_failure: "conflict", request_json: JSON.stringify(first.request)});
});

it("reports malformed and non-UUID heads without changing the original outbox", async () => {
  await setup();
  const {ownerId, template, mutationId} = await createUploadFixture();
  const legacy = await service.create(ownerId, {...input(), id: "legacy-template"});
  const eligible = await service.create(ownerId, input());
  const [, legacyEntry, goodEntry] = await service.listOutbox(ownerId);
  await db.runAsync("UPDATE workout_template_outbox SET snapshot_json='bad json' WHERE mutation_id=?", [mutationId]);
  const before = await snapshot();
  expect(await uploads.listChainHeads(ownerId)).toEqual([
    {status: "blocked", reason: "malformed", mutationId, templateId: template.id},
    {status: "blocked", reason: "non_uuid_identity", mutationId: legacyEntry.mutationId, templateId: legacy.id},
    {status: "eligible", mutationId: goodEntry.mutationId, templateId: eligible.id},
  ]);
  await expect(uploads.prepare(ownerId, legacyEntry.mutationId, currentSession)).rejects.toMatchObject({reason: "non_uuid_identity"});
  expect(await snapshot()).toEqual(before);
});

it("blocks a mutation whose local predecessor has no accepted server mapping", async () => {
  await setup();
  const {ownerId, template, mutationId} = await createUploadFixture();
  await service.update(ownerId, template.id, 1, {name: "Next"});
  const [, next] = await service.listOutbox(ownerId);
  await db.runAsync("UPDATE workout_template_outbox SET state='acknowledged' WHERE mutation_id=?", [mutationId]);
  expect(await uploads.listChainHeads(ownerId)).toEqual([
    {status: "blocked", reason: "missing_predecessor", mutationId: next.mutationId, templateId: template.id},
  ]);
  await expect(uploads.prepare(ownerId, next.mutationId, currentSession)).rejects.toMatchObject({reason: "missing_predecessor"});
  expect((await service.listOutbox(ownerId))[0].attemptCount).toBe(0);
});

it("blocks successors with inconsistent predecessor receipts while another chain stays eligible", async () => {
  await setup();
  const {ownerId, template, mutationId} = await createUploadFixture();
  await service.update(ownerId, template.id, 1, {name: "Next"});
  const independent = await service.create(ownerId, input());
  const [, next, other] = await service.listOutbox(ownerId);
  const first = await uploads.prepare(ownerId, mutationId, currentSession);
  const receipt = uploadReceipt(first);
  await uploads.acknowledge(ownerId, mutationId, first.attempt, receipt, currentSession);

  for (const mismatch of [
    {owner_id: randomUUID()}, {template_id: randomUUID()}, {mutation_id: randomUUID()},
    {accepted_revision_id: randomUUID()}, {server_revision: 2},
  ]) {
    await db.runAsync("UPDATE workout_template_uploads SET receipt_json=? WHERE mutation_id=?", [JSON.stringify({...receipt, ...mismatch}), mutationId]);
    expect(await uploads.listChainHeads(ownerId)).toEqual([
      {status: "blocked", reason: "malformed", mutationId: next.mutationId, templateId: template.id},
      {status: "eligible", mutationId: other.mutationId, templateId: independent.id},
    ]);
    await expect(uploads.prepare(ownerId, next.mutationId, currentSession)).rejects.toMatchObject({reason: "malformed"});
  }
  expect(await db.getFirstAsync("SELECT mutation_id FROM workout_template_uploads WHERE mutation_id=?", [next.mutationId])).toBeNull();
  expect((await service.listOutbox(ownerId)).find(entry => entry.mutationId === next.mutationId)?.attemptCount).toBe(0);
});

it("uses acknowledged predecessor evidence after reopening SQLite", async () => {
  await setup();
  const {ownerId, template, mutationId} = await createUploadFixture();
  await service.update(ownerId, template.id, 1, {name: "Next"});
  const [, next] = await service.listOutbox(ownerId);
  const first = await uploads.prepare(ownerId, mutationId, currentSession);
  await uploads.acknowledge(ownerId, mutationId, first.attempt, uploadReceipt(first), currentSession);

  const directory = mkdtempSync(join(tmpdir(), "template-predecessor-restart-"));
  const file = join(directory, "restart.sqlite");
  native.prepare("VACUUM INTO ?").run(file);
  const reopened = new DatabaseSync(file);
  try {
    reopened.exec("PRAGMA foreign_keys=ON");
    jest.mocked(getDB).mockResolvedValue(adapter(reopened));
    await expect(uploads.prepare(ownerId, next.mutationId, currentSession)).resolves.toMatchObject({
      attempt: 1, request: {p_expected_server_revision: 1, p_expected_predecessor_id: template.revisionId},
    });
  } finally {
    jest.mocked(getDB).mockResolvedValue(db);
    reopened.close();
    unlinkSync(file);
    rmdirSync(directory);
  }
});

it.each([
  ["INSERT ON workout_template_uploads", "request could not be frozen"],
  ["UPDATE ON workout_template_outbox", "attempt could not be prepared"],
])("rolls back preparation when %s affects no rows", async (operation, message) => {
  await setup();
  const {ownerId, mutationId} = await createUploadFixture();
  await db.execAsync(`CREATE TRIGGER ignore_upload_write BEFORE ${operation} BEGIN SELECT RAISE(IGNORE); END;`);
  await expect(uploads.prepare(ownerId, mutationId, currentSession)).rejects.toThrow(message);
  expect(await db.getFirstAsync("SELECT * FROM workout_template_uploads")).toBeNull();
  expect((await service.listOutbox(ownerId))[0]).toMatchObject({mutationId, state: "pending", attemptCount: 0});
});

it("rolls back preparation and acknowledgment when the transaction cannot complete", async () => {
  await setup();
  const {ownerId, mutationId} = await createUploadFixture();
  let sessionChecks = 0;
  await expect(uploads.prepare(ownerId, mutationId, () => ++sessionChecks === 1)).rejects.toThrow("session changed");
  expect(await db.getFirstAsync("SELECT * FROM workout_template_uploads")).toBeNull();
  expect((await service.listOutbox(ownerId))[0].attemptCount).toBe(0);

  const prepared = await uploads.prepare(ownerId, mutationId, currentSession);
  await db.execAsync(`CREATE TRIGGER ignore_template_receipt BEFORE UPDATE ON workout_template_uploads
    WHEN NEW.receipt_json IS NOT NULL BEGIN SELECT RAISE(IGNORE); END;`);
  await expect(uploads.acknowledge(ownerId, mutationId, prepared.attempt, uploadReceipt(prepared), currentSession))
    .rejects.toThrow("receipt could not be stored");
  expect(await service.listOutbox(ownerId, "in_flight")).toHaveLength(1);
  await db.execAsync("DROP TRIGGER ignore_template_receipt");
  await db.execAsync(`CREATE TRIGGER fail_template_ack BEFORE UPDATE ON workout_template_outbox
    WHEN NEW.state='acknowledged' BEGIN SELECT RAISE(ABORT, 'ack failed'); END;`);
  await expect(uploads.acknowledge(ownerId, mutationId, prepared.attempt, uploadReceipt(prepared), currentSession)).rejects.toThrow("ack failed");
  expect(await db.getFirstAsync("SELECT receipt_json, accepted_server_revision FROM workout_template_uploads"))
    .toEqual({receipt_json: null, accepted_server_revision: null});
  expect(await service.listOutbox(ownerId, "in_flight")).toHaveLength(1);
});

function rpcSuccess(request: WorkoutTemplateUploadRequest, replayed = false) {
  return {status: 200, error: null, data: {...uploadReceipt({request, attempt: 1}), replayed}};
}

const rpcFailure = (status: number, code: string) => ({status, data: null, error: {code}});

function uploadTestToken(ownerId: string, sessionId: unknown, issuedAt = 1) {
  const payload = Buffer.from(JSON.stringify({sub: ownerId, session_id: sessionId, iat: issuedAt, name: "Élan"})).toString("base64url");
  return `eyJhbGciOiJIUzI1NiJ9.${payload}.c2ln`;
}

function mockTemplateClient(ownerId: string, sessionId = randomUUID()) {
  const respond = jest.fn(async (request: WorkoutTemplateUploadRequest): Promise<unknown> => rpcSuccess(request));
  const rpc = jest.fn((_name: string, request: WorkoutTemplateUploadRequest) => ({abortSignal: () => respond(request)}));
  const unsubscribe = jest.fn();
  type TestSession = {user: {id: string}; access_token: string};
  let session: TestSession | null = {user: {id: ownerId}, access_token: uploadTestToken(ownerId, sessionId)};
  type SessionListener = (event: AuthChangeEvent, session: TestSession | null) => void;
  const listeners = new Set<SessionListener>();
  const client = {
    rpc,
    auth: {
      getSession: jest.fn(async () => ({data: {session}, error: null})),
      onAuthStateChange: jest.fn((callback: SessionListener) => {
        listeners.add(callback);
        return {data: {subscription: {unsubscribe: () => { listeners.delete(callback); unsubscribe(); }}}};
      }),
    },
  } as unknown as SupabaseClient;
  return {client, rpc, respond, unsubscribe, sessionId,
    setSession: (next: TestSession | null) => { session = next; },
    emit: (event: AuthChangeEvent, next: TestSession | null) => { session = next; for (const listener of listeners) listener(event, next); },
  };
}

it("uploads a four-mutation offline chain in order without invoking workout synchronization", async () => {
  await setup();
  const {ownerId, template} = await createUploadFixture();
  await service.update(ownerId, template.id, 1, {name: "Second"});
  await service.update(ownerId, template.id, 2, {name: "Third"});
  const deleted = await service.delete(ownerId, template.id, 3);
  const queued = await service.listOutbox(ownerId);
  const {client, rpc, unsubscribe} = mockTemplateClient(ownerId);
  const workoutCalls = [jest.spyOn(syncService, "sync"), jest.spyOn(syncService, "pushToSupabase"), jest.spyOn(syncService, "refreshWorkouts")];
  expect(await uploadPendingWorkoutTemplates(client, ownerId, currentSession)).toMatchObject({uploaded: 4, replayed: 0, sessionCancelled: false});
  expect(rpc.mock.calls).toEqual(queued.map((entry, index) => ["apply_workout_template_mutation_v1", expect.objectContaining({
    p_expected_owner: ownerId, p_template_id: template.id, p_mutation_id: entry.mutationId, p_revision_id: entry.revisionId,
    p_operation: entry.operation, p_expected_server_revision: index, p_expected_predecessor_id: queued[index - 1]?.revisionId ?? null,
  })]));
  expect(rpc.mock.calls[3][1].p_document).toBeNull();
  expect(await service.get(ownerId, template.id, {includeDeleted: true})).toEqual(deleted);
  expect(await service.listOutbox(ownerId, "acknowledged")).toHaveLength(4);
  workoutCalls.forEach(call => expect(call).not.toHaveBeenCalled());
  expect(unsubscribe).toHaveBeenCalledTimes(1);
});

it.each(["lost response", "interrupted acknowledgment"])("replays the exact frozen request after a %s", async interruption => {
  await setup();
  const {ownerId} = await createUploadFixture();
  const {client, rpc, respond, sessionId, setSession} = mockTemplateClient(ownerId);
  if (interruption === "lost response") respond.mockRejectedValueOnce(new Error("transport disconnected"));
  else await db.execAsync(`CREATE TRIGGER interrupt_upload_ack BEFORE UPDATE ON workout_template_outbox
    WHEN NEW.state='acknowledged' BEGIN SELECT RAISE(ABORT, 'interrupted'); END;`);

  const first = await uploadPendingWorkoutTemplates(client, ownerId, currentSession);
  expect(first).toMatchObject(interruption === "lost response"
    ? {uploaded: 0, retryableFailures: 1, stopReason: "retryable"}
    : {uploaded: 0, retryableFailures: 0, stopReason: "unexpected"});
  expect(await service.listOutbox(ownerId, "in_flight")).toHaveLength(1);

  await db.execAsync("DROP TRIGGER IF EXISTS interrupt_upload_ack");
  setSession({user: {id: ownerId}, access_token: uploadTestToken(ownerId, sessionId, 2)});
  respond.mockImplementationOnce(async request => rpcSuccess(request, true));
  expect(await uploadPendingWorkoutTemplates(client, ownerId, currentSession)).toMatchObject({uploaded: 0, replayed: 1});
  expect(rpc.mock.calls).toHaveLength(2);
  expect(rpc.mock.calls[1]).toEqual(rpc.mock.calls[0]);
  expect(await service.listOutbox(ownerId, "acknowledged")).toHaveLength(1);
});

it.each([
  ["conflict", rpcFailure(409, "PT409"), "conflict"],
  ["invalid payload", rpcFailure(400, "22023"), "invalid_payload"],
  ["malformed receipt", {status: 200, data: {version: 1}, error: null}, "invalid_receipt"],
] as const)("handles %s without uploading its successor or stopping an independent chain", async (_label, response, reason) => {
  await setup();
  const {ownerId, template, mutationId} = await createUploadFixture();
  await service.update(ownerId, template.id, 1, {name: "Dependent"});
  const independent = await service.create(ownerId, input());
  const {client, rpc, respond} = mockTemplateClient(ownerId);
  respond.mockResolvedValueOnce(response);
  expect(await uploadPendingWorkoutTemplates(client, ownerId, currentSession)).toMatchObject({
    uploaded: 1, conflictedChains: reason === "conflict" ? 1 : 0, blockedChains: reason === "conflict" ? 0 : 1,
    chainFailures: [{templateId: template.id, mutationId, reason}],
  });
  expect(rpc.mock.calls.map(([, request]) => request.p_template_id)).toEqual([template.id, independent.id]);
  expect(await service.listOutbox(ownerId, reason === "conflict" ? "conflict" : "in_flight")).toMatchObject([{mutationId}]);
  expect(await service.listOutbox(ownerId)).toMatchObject([{templateId: template.id, revision: 2}]);
});

it.each([
  [rpcFailure(403, "42501"), "authentication"],
  [rpcFailure(500, "XX000"), "unexpected"],
] as const)("stops the pass on %j and keeps the frozen request", async (response, stopReason) => {
  await setup();
  const {ownerId, mutationId} = await createUploadFixture();
  await service.create(ownerId, input());
  const {client, rpc, respond} = mockTemplateClient(ownerId);
  respond.mockResolvedValueOnce(response);
  expect(await uploadPendingWorkoutTemplates(client, ownerId, currentSession)).toMatchObject({uploaded: 0, stopReason});
  expect(rpc).toHaveBeenCalledTimes(1);
  expect(await service.listOutbox(ownerId, "in_flight")).toMatchObject([{mutationId}]);
  expect(await service.listOutbox(ownerId, "acknowledged")).toHaveLength(0);
});

it("times out a stalled RPC and keeps its request available for replay", async () => {
  await setup();
  const {ownerId, mutationId} = await createUploadFixture();
  const {client, respond} = mockTemplateClient(ownerId);
  let started!: () => void;
  const sending = new Promise<void>(resolve => { started = resolve; });
  respond.mockImplementationOnce(() => { started(); return new Promise(() => {}); });
  jest.useFakeTimers();
  try {
    const pass = uploadPendingWorkoutTemplates(client, ownerId, currentSession);
    await sending;
    await jest.advanceTimersByTimeAsync(30_000);
    expect(await pass).toMatchObject({uploaded: 0, retryableFailures: 1, stopReason: "retryable"});
    expect(await service.listOutbox(ownerId, "in_flight")).toMatchObject([{mutationId}]);
  } finally {
    jest.useRealTimers();
  }
});

it.each(["account switch", "sign-out", "same-account sign-out and sign-in", "same-owner session replacement", "caller generation change", "malformed refreshed session"])("ignores a successful RPC response after %s", async transition => {
  await setup();
  const {ownerId, mutationId} = await createUploadFixture();
  await service.create(ownerId, input());
  const {client, rpc, respond, emit, unsubscribe} = mockTemplateClient(ownerId);
  let current = true;
  respond.mockImplementationOnce(async request => {
    if (transition === "caller generation change") current = false;
    else if (transition === "malformed refreshed session") {
      emit("TOKEN_REFRESHED", {user: {id: ownerId}, access_token: uploadTestToken(ownerId, "not-a-uuid")});
    } else {
      if (transition === "sign-out" || transition === "same-account sign-out and sign-in") emit("SIGNED_OUT", null);
      if (transition !== "sign-out") {
        const nextOwner = transition === "account switch" ? randomUUID() : ownerId;
        emit("SIGNED_IN", {user: {id: nextOwner}, access_token: uploadTestToken(nextOwner, randomUUID())});
      }
    }
    return rpcSuccess(request);
  });
  expect(await uploadPendingWorkoutTemplates(client, ownerId, () => current)).toMatchObject({uploaded: 0, sessionCancelled: true});
  expect(rpc).toHaveBeenCalledTimes(1);
  expect(unsubscribe).toHaveBeenCalledTimes(1);
  expect(await service.listOutbox(ownerId, "in_flight")).toMatchObject([{mutationId}]);
  expect(await service.listOutbox(ownerId, "acknowledged")).toHaveLength(0);
});

it("continues uploading through JWT rotation within the same owner and session", async () => {
  await setup();
  const {ownerId} = await createUploadFixture();
  await service.create(ownerId, input());
  const {client, rpc, respond, emit, sessionId} = mockTemplateClient(ownerId);
  respond.mockImplementationOnce(async request => {
    emit("TOKEN_REFRESHED", {user: {id: ownerId}, access_token: uploadTestToken(ownerId, sessionId, 2)});
    return rpcSuccess(request);
  });
  expect(await uploadPendingWorkoutTemplates(client, ownerId, currentSession)).toMatchObject({uploaded: 2, sessionCancelled: false});
  expect(rpc).toHaveBeenCalledTimes(2);
  expect(await service.listOutbox(ownerId, "acknowledged")).toHaveLength(2);
});

it.each([undefined, null, "not-a-uuid", 123])("fails closed on an invalid JWT session_id (%s)", async sessionId => {
  await setup();
  const {ownerId, mutationId} = await createUploadFixture();
  const {client, rpc, setSession} = mockTemplateClient(ownerId);
  setSession({user: {id: ownerId}, access_token: uploadTestToken(ownerId, sessionId)});
  expect(await uploadPendingWorkoutTemplates(client, ownerId, currentSession)).toMatchObject({sessionCancelled: true});
  expect(rpc).not.toHaveBeenCalled();
  expect(await service.listOutbox(ownerId)).toMatchObject([{mutationId, state: "pending", attemptCount: 0}]);
});

it("fails closed when the JWT subject disagrees with the authenticated user", async () => {
  await setup();
  const {ownerId} = await createUploadFixture();
  const {client, rpc, setSession, sessionId} = mockTemplateClient(ownerId);
  setSession({user: {id: ownerId}, access_token: uploadTestToken(randomUUID(), sessionId)});
  expect(await uploadPendingWorkoutTemplates(client, ownerId, currentSession)).toMatchObject({sessionCancelled: true});
  expect(rpc).not.toHaveBeenCalled();
});

it("does not prepare a mutation for a different authenticated account", async () => {
  await setup();
  const {ownerId, mutationId} = await createUploadFixture();
  const {client, rpc} = mockTemplateClient(randomUUID());
  expect(await uploadPendingWorkoutTemplates(client, ownerId, currentSession)).toMatchObject({sessionCancelled: true});
  expect(rpc).not.toHaveBeenCalled();
  expect(await service.listOutbox(ownerId)).toMatchObject([{mutationId, state: "pending", attemptCount: 0}]);
});

it("acknowledges the in-flight revision while deferring local edits and new templates until the next pass", async () => {
  await setup();
  const {ownerId, template} = await createUploadFixture();
  const {client, rpc, respond} = mockTemplateClient(ownerId);
  respond.mockImplementationOnce(async request => {
    await service.update(ownerId, template.id, 1, {name: "During upload"});
    await service.create(ownerId, input());
    return rpcSuccess(request);
  });
  expect(await uploadPendingWorkoutTemplates(client, ownerId, currentSession)).toMatchObject({uploaded: 1});
  expect(rpc).toHaveBeenCalledTimes(1);
  expect(await service.get(ownerId, template.id)).toMatchObject({name: "During upload", revision: 2});
  expect(await service.listOutbox(ownerId)).toHaveLength(2);
  expect(await uploadPendingWorkoutTemplates(client, ownerId, currentSession)).toMatchObject({uploaded: 2});
  expect(rpc).toHaveBeenCalledTimes(3);
});

describe("template uploads under the workout sync coordinator", () => {
  const flag = "EXPO_PUBLIC_WORKOUT_TEMPLATE_UPLOAD";
  const downloadFlag = "EXPO_PUBLIC_WORKOUT_TEMPLATE_DOWNLOAD";
  let originalFlag: string | undefined;
  let originalDownload: string | undefined;
  beforeEach(() => {
    originalFlag = process.env[flag];
    originalDownload = process.env[downloadFlag];
    delete process.env[downloadFlag];
    process.env[flag] = "1";
    jest.spyOn(syncService, "isOnline").mockResolvedValue(true);
  });
  afterEach(() => {
    if (originalFlag === undefined) delete process.env[flag];
    else process.env[flag] = originalFlag;
    if (originalDownload === undefined) delete process.env[downloadFlag];
    else process.env[downloadFlag] = originalDownload;
    syncService.setAuthenticatedUser(null);
  });

  async function coordinatedFixture() {
    await setup();
    const fixture = await createUploadFixture();
    syncService.setAuthenticatedUser(fixture.ownerId);
    const mock = mockTemplateClient(fixture.ownerId);
    const range = jest.fn(async () => ({data: [], error: null}));
    const query = {select: () => query, eq: () => query, order: () => query, range};
    const readPage = jest.fn<Promise<{data: unknown; error: unknown}>, []>(async () => ({data: [], error: null}));
    const templateQuery = {
      select: () => templateQuery, eq: () => templateQuery, order: () => templateQuery, limit: () => templateQuery,
      gt: jest.fn().mockReturnThis(), abortSignal: readPage,
    };
    const from = jest.fn((table: string) => table === "workout_templates" ? templateQuery : query);
    Object.assign(mock.client, {from});
    return {...fixture, ...mock, from, range, readPage, templateQuery};
  }

  it("runs the initial workout pull before the template pass at startup", async () => {
    const {ownerId, client, rpc, from} = await coordinatedFixture();
    expect(await syncService.syncOnStartup(client, ownerId, currentSession)).toMatchObject({
      workout: {success: true}, templateUpload: {status: "completed", result: {uploaded: 1}},
    });
    expect(from).toHaveBeenCalledWith("workouts");
    expect(from.mock.invocationCallOrder[0]).toBeLessThan(rpc.mock.invocationCallOrder[0]);
  });

  it("preserves a successful Settings refresh when the template RPC fails", async () => {
    const {ownerId, client, respond, from} = await coordinatedFixture();
    respond.mockResolvedValueOnce(rpcFailure(500, "XX000"));
    expect(await syncService.refreshFromSettings(client, ownerId, currentSession)).toMatchObject({
      workout: {success: true}, templateUpload: {status: "completed", result: {stopReason: "unexpected"}},
    });
    expect(from).toHaveBeenCalledWith("workouts");
    expect(await service.listOutbox(ownerId, "in_flight")).toHaveLength(1);
  });

  it("leaves uploads off by default and leaves the workout-only push independent", async () => {
    const {ownerId, client, rpc} = await coordinatedFixture();
    delete process.env[flag];
    expect(await syncService.syncOnStartup(client, ownerId, currentSession)).toEqual({workout: {success: true}, templateUpload: undefined});
    expect(await syncService.refreshFromSettings(client, ownerId, currentSession)).toEqual({workout: {success: true}, templateUpload: undefined});
    process.env[flag] = "1";
    expect(await syncService.pushToSupabase(ownerId, client)).toMatchObject({success: true});
    expect(rpc).not.toHaveBeenCalled();
    expect(await service.listOutbox(ownerId)).toHaveLength(1);
  });

  it("coalesces overlapping template passes while preserving both workout stages", async () => {
    const {ownerId, client, rpc, respond, from} = await coordinatedFixture();
    let start!: () => void;
    const started = new Promise<void>(resolve => { start = resolve; });
    let finish!: () => void;
    const held = new Promise<void>(resolve => { finish = resolve; });
    respond.mockImplementationOnce(async request => { start(); await held; return rpcSuccess(request); });
    const startup = syncService.syncOnStartup(client, ownerId, currentSession);
    await started;
    const refresh = syncService.refreshFromSettings(client, ownerId, currentSession);
    expect(syncService.refreshFromSettings(client, ownerId, currentSession)).toBe(refresh);
    expect(from).toHaveBeenCalledTimes(1);
    finish();
    const [first, second] = await Promise.all([startup, refresh]);
    expect(second.workout.success).toBe(true);
    expect(second.templateUpload).toBe(first.templateUpload);
    expect(from).toHaveBeenCalledTimes(2);
    expect(rpc).toHaveBeenCalledTimes(1);
    await service.create(ownerId, input());
    await syncService.refreshFromSettings(client, ownerId, currentSession);
    expect(rpc).toHaveBeenCalledTimes(2);
  });

  it("continues template uploads after a protected workout-refresh race", async () => {
    const {ownerId, client, range} = await coordinatedFixture();
    range.mockImplementationOnce(async () => {
      await db.runAsync("INSERT INTO sync_queue (user_id, table_name, record_id, operation) VALUES (?, 'workouts', 'late', 'insert')", [ownerId]);
      return {data: [], error: null};
    });
    expect(await syncService.refreshFromSettings(client, ownerId, currentSession)).toMatchObject({
      workout: {success: false, error: "Refresh cancelled because workout changes became pending during fetch"},
      templateUpload: {status: "completed", result: {uploaded: 1}},
    });
    expect(await db.getFirstAsync("SELECT synced FROM sync_queue WHERE record_id='late'")).toEqual({synced: 0});
  });

  it("skips templates when the workout stage fails without evidence it is safe to continue", async () => {
    const {ownerId, client, range, rpc} = await coordinatedFixture();
    range.mockRejectedValueOnce(new Error("Workout request failed"));
    expect(await syncService.refreshFromSettings(client, ownerId, currentSession)).toEqual({
      workout: {success: false, error: "Workout request failed"},
      templateUpload: {status: "skipped", reason: "unsafe_workout_failure"},
    });
    expect(rpc).not.toHaveBeenCalled();
  });

  it.each(["account switch", "sign-out", "token refresh"])("honors %s while a coordinated RPC is in flight", async transition => {
    const {ownerId, client, respond, emit, sessionId, rpc, mutationId} = await coordinatedFixture();
    await service.create(ownerId, input());
    respond.mockImplementationOnce(async request => {
      if (transition === "token refresh") {
        emit("TOKEN_REFRESHED", {user: {id: ownerId}, access_token: uploadTestToken(ownerId, sessionId, 2)});
      } else {
        const next = transition === "sign-out" ? null : randomUUID();
        syncService.setAuthenticatedUser(next);
        if (next) emit("SIGNED_IN", {user: {id: next}, access_token: uploadTestToken(next, randomUUID())});
        else emit("SIGNED_OUT", null);
      }
      return rpcSuccess(request);
    });
    const pass = syncService.syncOnStartup(client, ownerId, currentSession);
    if (transition === "token refresh") {
      await expect(pass).resolves.toMatchObject({templateUpload: {status: "completed", result: {uploaded: 2, sessionCancelled: false}}});
      expect(rpc).toHaveBeenCalledTimes(2);
    } else {
      await expect(pass).rejects.toThrow("session changed");
      expect(rpc).toHaveBeenCalledTimes(1);
      expect(await service.listOutbox(ownerId, "in_flight")).toMatchObject([{mutationId}]);
      expect(await service.listOutbox(ownerId, "acknowledged")).toHaveLength(0);
    }
  });

  function pullRow(ownerId: string) {
    const time = "2030-01-01T00:00:00.000Z";
    return {owner_id: ownerId, template_id: randomUUID(), accepted_revision_id: randomUUID(),
      name: "Pulled template", description: null, workout_type: "strength", payload_version: 1,
      content: input().content, server_revision: 1, created_at: time, updated_at: time, deleted_at: null};
  }

  it("runs workout, upload, then download with both flags, and coalesces overlapping startup and refresh", async () => {
    process.env[downloadFlag] = "1";
    const {ownerId, client, rpc, readPage, from} = await coordinatedFixture();
    const row = pullRow(ownerId);
    let started!: () => void;
    const inDownload = new Promise<void>(resolve => { started = resolve; });
    let finish!: () => void;
    const hold = new Promise<void>(resolve => { finish = resolve; });
    readPage.mockImplementationOnce(async () => { started(); await hold; return {data: [row], error: null}; });
    const startup = syncService.syncOnStartup(client, ownerId, currentSession);
    await inDownload;
    const refresh = syncService.refreshFromSettings(client, ownerId, currentSession);
    finish();
    const [first, second] = await Promise.all([startup, refresh]);
    expect(first).toMatchObject({workout: {success: true}, templateUpload: {result: {uploaded: 1}},
      templateDownload: {status: "completed", counts: {pages: 1, imported: 1}}});
    expect(second.templateDownload).toBe(first.templateDownload);
    expect(from.mock.calls.filter(([table]) => table === "workouts")).toHaveLength(2);
    expect(from.mock.invocationCallOrder[0]).toBeLessThan(rpc.mock.invocationCallOrder[0]);
    expect(rpc.mock.invocationCallOrder[0]).toBeLessThan(readPage.mock.invocationCallOrder[0]);
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(readPage).toHaveBeenCalledTimes(2);
  });

  it("requires both flags for pulls and leaves workout-only push and refresh independent", async () => {
    const {ownerId, client, readPage, rpc} = await coordinatedFixture();
    expect(await syncService.syncOnStartup(client, ownerId, currentSession)).not.toHaveProperty("templateDownload");
    expect(rpc).toHaveBeenCalledTimes(1);
    process.env[downloadFlag] = "1";
    delete process.env[flag];
    expect(await syncService.refreshFromSettings(client, ownerId, currentSession)).not.toHaveProperty("templateDownload");
    process.env[flag] = "1";
    await syncService.pushToSupabase(ownerId, client);
    await syncService.refreshWorkouts(client, ownerId);
    expect(readPage).not.toHaveBeenCalled();
  });

  it("runs the pull after a chain conflict and keeps the outbox conflict unresolved", async () => {
    process.env[downloadFlag] = "1";
    const {ownerId, client, template, respond, readPage} = await coordinatedFixture();
    respond.mockResolvedValueOnce(rpcFailure(409, "PT409"));
    readPage.mockResolvedValueOnce({data: [{...pullRow(ownerId), template_id: template.id}], error: null});
    expect(await syncService.refreshFromSettings(client, ownerId, currentSession)).toMatchObject({
      templateUpload: {result: {conflictedChains: 1}},
      templateDownload: {status: "completed", counts: {conflicted: 1, imported: 0}},
    });
    expect(await service.listOutbox(ownerId, "conflict")).toHaveLength(1);
    expect(await getAcceptedTemplateBaseline(db, ownerId, template.id)).toBeNull();
  });

  it.each([[401, "42501", "authentication"], [503, "08P01", "upload_stopped"]])(
    "skips download after a global upload failure (%s)", async (status, code, reason) => {
      process.env[downloadFlag] = "1";
      const {ownerId, client, respond, readPage} = await coordinatedFixture();
      respond.mockResolvedValueOnce(rpcFailure(Number(status), String(code)));
      expect(await syncService.refreshFromSettings(client, ownerId, currentSession)).toMatchObject({
        workout: {success: true}, templateDownload: {status: "skipped", reason},
      });
      expect(readPage).not.toHaveBeenCalled();
    },
  );

  it("reports committed counts, notifies only the owner, and restarts a partial scan at the first ID", async () => {
    process.env[downloadFlag] = "1";
    const {ownerId, client, readPage, templateQuery} = await coordinatedFixture();
    const row = pullRow(ownerId);
    readPage.mockResolvedValueOnce({data: [row], error: null}).mockResolvedValueOnce({data: null, error: new Error("transport")});
    const change = jest.fn();
    const wrongOwner = jest.fn();
    const off = subscribeTemplateLibraryChanges(ownerId, change);
    const offOther = subscribeTemplateLibraryChanges(randomUUID(), wrongOwner);
    try {
      expect(await syncService.refreshFromSettings(client, ownerId, currentSession)).toMatchObject({
        workout: {success: true}, templateDownload: {status: "incomplete", counts: {pages: 1, imported: 1},
          reason: "fetch_failed", error: "Workout template download page failed"},
      });
      expect(change).toHaveBeenCalledTimes(1);
      expect(wrongOwner).not.toHaveBeenCalled();
      expect(await service.get(ownerId, row.template_id)).not.toBeNull();
      readPage.mockResolvedValueOnce({data: [row], error: null});
      expect(await syncService.refreshFromSettings(client, ownerId, currentSession)).toMatchObject({
        templateDownload: {status: "completed", counts: {pages: 1, imported: 0, unchanged: 1}},
      });
      expect(templateQuery.gt.mock.calls).toEqual([["template_id", row.template_id], ["template_id", row.template_id]]);
      expect(change).toHaveBeenCalledTimes(1);
    } finally {
      off();
      offOther();
    }
  });

  it.each(["account switch", "sign-out", "same-owner new session", "token refresh"])(
    "guards download commits across %s", async transition => {
      process.env[downloadFlag] = "1";
      const {ownerId, client, readPage, emit, sessionId} = await coordinatedFixture();
      const row = pullRow(ownerId);
      readPage.mockImplementationOnce(async () => {
        if (transition === "sign-out") emit("SIGNED_OUT", null);
        else {
          const nextOwner = transition === "account switch" ? randomUUID() : ownerId;
          const nextSession = transition === "token refresh" ? sessionId : randomUUID();
          emit(transition === "token refresh" ? "TOKEN_REFRESHED" : "SIGNED_IN",
            {user: {id: nextOwner}, access_token: uploadTestToken(nextOwner, nextSession, 2)});
        }
        return {data: [row], error: null};
      });
      const result = await syncService.refreshFromSettings(client, ownerId, currentSession);
      if (transition === "token refresh") {
        expect(result.templateDownload).toMatchObject({status: "completed", counts: {imported: 1}});
        expect(await service.get(ownerId, row.template_id)).not.toBeNull();
      } else {
        expect(result.templateDownload).toMatchObject({status: "incomplete", reason: "session_changed", counts: {pages: 0}});
        expect(await service.get(ownerId, row.template_id)).toBeNull();
      }
    },
  );
});

describe("standalone Stage 4D.1 native migration scenarios", () => {
  const scenario = require("../../scripts/android-template-migration/scenario.cjs");
  const {verifyManifest} = require("../../scripts/android-template-migration/run.cjs");

  it.each([1, 2])("verifies original v%s through v3 against SQLite", async version => {
    const connection = new DatabaseSync(":memory:");
    try {
      await expect(scenario.runScenario(adapter(connection), version, initializeWorkoutTemplateSchema))
        .resolves.toMatchObject({from: version, to: 3, baselines: version === 1 ? 0 : 1, rollback: true, idempotent: true});
    } finally {
      connection.close();
    }
  });

  it("rejects live filenames, occupied fixture paths, and mismatched native paths", async () => {
    const nonce = "a".repeat(32);
    expect(() => scenario.databasePath("/sqlite", "workout.db")).toThrow("Unsafe");
    expect(() => scenario.databasePath("/sqlite", "../workout.db")).toThrow("Unsafe");
    const sqlite = {defaultDatabaseDirectory: "/sqlite", openDatabaseAsync: jest.fn(), deleteDatabaseAsync: jest.fn()};
    await expect(scenario.runNative(sqlite, jest.fn(), nonce, async () => true)).rejects.toThrow("already occupied");
    expect(sqlite.openDatabaseAsync).not.toHaveBeenCalled();
    const closeAsync = jest.fn();
    sqlite.openDatabaseAsync.mockResolvedValue({databasePath: "/sqlite/workout.db", closeAsync});
    await expect(scenario.runNative(sqlite, jest.fn(), nonce, async () => false)).rejects.toThrow("Unexpected disposable");
    expect(closeAsync).toHaveBeenCalledTimes(1);
    expect(sqlite.deleteDatabaseAsync).not.toHaveBeenCalled();
  });

  it("requires the nonce-bound standalone Android bundle on the dedicated Metro port", () => {
    const nonce = "b".repeat(32);
    const manifest = {
      launchAsset: {url: "http://127.0.0.1:8082/entry.bundle?platform=android&dev=true"},
      extra: {expoClient: {slug: "stage-4d1-native-migration", extra: {stage4d1Run: nonce}}},
    };
    expect(() => verifyManifest(manifest, nonce)).not.toThrow();
    expect(() => verifyManifest(manifest, "c".repeat(32))).toThrow();
    for (const url of ["http://127.0.0.1:8081/entry.bundle?platform=android&dev=true",
      "http://127.0.0.1:8082/.expo/.virtual-metro-entry.bundle?platform=android&dev=true"]) {
      expect(() => verifyManifest({...manifest, launchAsset: {url}}, nonce)).toThrow();
    }
  });
});

describe("workout template download", () => {
  const owner = "00000000-0000-4000-8000-000000001001";
  const remoteId = (value: number) => "00000000-0000-4000-8000-" + String(value).padStart(12, "0");
  const time = "2030-01-01T00:00:00.000Z";
  const fixtures = require("../../docs/stage-4b-workout-template-fixtures.json");
  function remote(id = 10, revision = 1, overrides = {}) {
    const content = fixtures[0].template.content;
    return {owner_id: owner, template_id: remoteId(id), name: "Remote " + id, description: null,
      workout_type: content.workoutType, payload_version: content.version, content, server_revision: revision,
      accepted_revision_id: remoteId(id * 100 + revision), created_at: time, updated_at: time, deleted_at: null,
      ...overrides};
  }
  function mockDownload(...pages: (unknown[] | Error | (() => Promise<unknown[]>))[]) {
    const auth = mockTemplateClient(owner);
    const respond = jest.fn(async (_signal: AbortSignal) => {
      const page = pages.shift() ?? [];
      if (page instanceof Error) return {data: null, error: page};
      return {data: typeof page === "function" ? await page() : page, error: null};
    });
    const query = {
      select: jest.fn().mockReturnThis(), eq: jest.fn().mockReturnThis(), gt: jest.fn().mockReturnThis(),
      order: jest.fn().mockReturnThis(), limit: jest.fn().mockReturnThis(), abortSignal: respond,
    };
    const from = jest.fn(() => query);
    return {...auth, client: Object.assign(auth.client, {from}), from, query, respond};
  }
  const run = (remoteMock: ReturnType<typeof mockDownload>, guard = currentSession) =>
    downloadWorkoutTemplates(remoteMock.client, owner, guard);
  const conflicts = () => db.getAllAsync("SELECT * FROM workout_template_remote_conflicts ORDER BY template_id");

  beforeEach(async () => {
    await setup();
    await db.runAsync("INSERT INTO profiles (id) VALUES (?)", [owner]);
  });

  it("uses owner-scoped keyset pages, round-trips mapper payloads, and preserves absence and tombstones", async () => {
    const rows = fixtures.map(({template}: any, index: number) => remote(10 + index, index + 7, {
      content: template.content, workout_type: template.content.workoutType,
      deleted_at: index === fixtures.length - 1 ? time : null,
    }));
    const request = mockDownload(rows.slice(0, 2), rows.slice(2), []);
    expect(await run(request)).toEqual({pages: 2, imported: rows.length, conflicted: 0, unchanged: 0});
    expect(request.from.mock.calls).toEqual(Array.from({length: 3}, () => ["workout_templates"]));
    expect(request.query.eq.mock.calls).toEqual(Array.from({length: 3}, () => ["owner_id", owner]));
    expect(request.query.order).toHaveBeenCalledWith("template_id", {ascending: true});
    expect(request.query.limit).toHaveBeenCalledWith(100);
    expect(request.query.gt.mock.calls).toEqual([["template_id", rows[1].template_id], ["template_id", rows.at(-1).template_id]]);
    expect(request.query.select.mock.calls[0][0]).toContain("deleted_at");
    expect(request.rpc).not.toHaveBeenCalled();
    for (const row of rows) {
      expect(await service.get(owner, row.template_id, {includeDeleted: true})).toMatchObject({
        content: row.content, deletedAt: row.deleted_at, revision: 1,
      });
      expect(await getAcceptedTemplateBaseline(db, owner, row.template_id)).toMatchObject({
        serverRevision: row.server_revision, acceptedRevisionId: row.accepted_revision_id, source: "pull",
      });
    }
    expect(await service.list(owner)).toHaveLength(rows.length - 1);
    expect(await service.listOutbox(owner)).toEqual([]);
    const before = await snapshot();
    expect(await run(mockDownload(rows.slice(0, 1)))).toMatchObject({unchanged: 1});
    expect(await snapshot()).toEqual(before);
  });

  it("uses the pull baseline as the exact predecessor of the first local upload", async () => {
    const downloaded = remote(10, 7);
    await run(mockDownload([downloaded]));
    const saved = await service.get(owner, downloaded.template_id);
    expect(saved?.revisionId).not.toBe(downloaded.accepted_revision_id);
    await service.update(owner, downloaded.template_id, 1, {name: "Local edit"});
    const [queued] = await service.listOutbox(owner);
    const {request} = await uploads.prepare(owner, queued.mutationId, currentSession);
    expect(request).toMatchObject({
      p_operation: "update", p_expected_server_revision: 7, p_expected_predecessor_id: downloaded.accepted_revision_id,
      p_document: {name: "Local edit"},
    });
  });

  it("applies clean changes with increasing local revisions and never resurrects a tombstone", async () => {
    await run(mockDownload([remote(10, 4)]));
    await run(mockDownload([remote(10, 5, {deleted_at: time})]));
    expect(await service.get(owner, remoteId(10))).toBeNull();
    expect(await service.get(owner, remoteId(10), {includeDeleted: true})).toMatchObject({revision: 2, deletedAt: time});
    expect(await run(mockDownload([remote(10, 3)]))).toMatchObject({unchanged: 1});
    expect(await run(mockDownload([remote(10, 6)]))).toMatchObject({conflicted: 1});
    expect(await service.get(owner, remoteId(10))).toBeNull();
    expect(JSON.parse((await conflicts())[0].snapshot_json)).toMatchObject({reason: "tombstone_conflict"});
    expect(await service.listOutbox(owner)).toEqual([]);
  });

  it("rechecks mutations written during fetch, preserves frozen requests, and records only newer conflict evidence", async () => {
    await run(mockDownload([remote(10, 4)]));
    const base = await getAcceptedTemplateBaseline(db, owner, remoteId(10));
    const mocked = mockDownload(async () => {
      await service.update(owner, remoteId(10), 1, {name: "Local edit during fetch"});
      const [queued] = await service.listOutbox(owner);
      await uploads.prepare(owner, queued.mutationId, currentSession);
      return [remote(10, 6, {deleted_at: time})];
    });
    expect(await run(mocked)).toMatchObject({conflicted: 1});
    const before = await snapshot();
    const uploadRows = await db.getAllAsync("SELECT * FROM workout_template_uploads");
    expect(before[1][0]).toMatchObject({state: "in_flight"});
    expect(uploadRows[0].receipt_json).toBeNull();
    expect(await run(mockDownload([remote(10, 5)]))).toMatchObject({unchanged: 1});
    expect(await run(mockDownload([remote(10, 7)]))).toMatchObject({conflicted: 1});
    expect(await snapshot()).toEqual(before);
    expect(await db.getAllAsync("SELECT * FROM workout_template_uploads")).toEqual(uploadRows);
    expect(await getAcceptedTemplateBaseline(db, owner, remoteId(10))).toEqual(base);
    expect(await conflicts()).toMatchObject([{server_revision: 7}]);
  });

  it("rechecks an accepted upload during fetch and applies a later remote revision once the local row is clean", async () => {
    await run(mockDownload([remote(10, 4)]));
    const updated = await service.update(owner, remoteId(10), 1, {name: "Local edit"});
    const [queued] = await service.listOutbox(owner);
    const prepared = await uploads.prepare(owner, queued.mutationId, currentSession);
    const previouslyConflicting = remote(10, 5, {accepted_revision_id: updated.revisionId});
    expect(await run(mockDownload([previouslyConflicting]))).toMatchObject({conflicted: 1});
    const stalePage = mockDownload(async () => {
      await uploads.acknowledge(owner, queued.mutationId, prepared.attempt, uploadReceipt(prepared), currentSession);
      return [remote(10, 4)];
    });
    expect(await run(stalePage)).toMatchObject({unchanged: 1});
    expect(await service.get(owner, remoteId(10))).toMatchObject({name: updated.name, revision: 2});
    expect(await run(mockDownload([remote(10, 6)]))).toMatchObject({imported: 1});
    expect(await service.get(owner, remoteId(10))).toMatchObject({revision: 3});
    expect((await snapshot())[1]).toMatchObject([{state: "acknowledged", mutation_id: queued.mutationId}]);
    expect(await conflicts()).toMatchObject([{server_revision: 5}]);
  });

  it("preserves pending creates without assuming a baseline or acknowledging their remote revision", async () => {
    const local = await service.create(owner, {id: remoteId(10), ...input()});
    expect(await run(mockDownload([remote(10, 1, {accepted_revision_id: local.revisionId})]))).toMatchObject({conflicted: 1});
    expect(await service.get(owner, local.id)).toEqual(local);
    expect(await service.listOutbox(owner)).toMatchObject([{state: "pending"}]);
    expect(await getAcceptedTemplateBaseline(db, owner, local.id)).toBeNull();
  });

  it.each([
    {owner_id: remoteId(999)}, {server_revision: 0}, {server_revision: Number.MAX_SAFE_INTEGER + 1},
    {server_revision: "1"}, {accepted_revision_id: "bad"}, {payload_version: 2},
    {workout_type: "cardio"}, {content: {version: 1}}, {deleted_at: "not a timestamp"},
  ])("rejects a malformed page before any row is written (%j)", async adjustment => {
    await expect(run(mockDownload([remote(10), remote(20, 1, adjustment)]))).rejects.toThrow();
    expect(await snapshot()).toEqual([[], []]);
  });

  it("stops on a non-advancing cursor and safely replays previously committed pages", async () => {
    await expect(run(mockDownload([remote(10)], [remote(10)]))).rejects.toThrow("cursor");
    const saved = await service.get(owner, remoteId(10));
    expect(saved).not.toBeNull();
    await expect(run(mockDownload([remote(10)], new Error("interrupted")))).rejects.toThrow("page failed");
    expect(await run(mockDownload([remote(10), remote(20)]))).toMatchObject({unchanged: 1, imported: 1});
    expect(await service.get(owner, remoteId(10))).toEqual(saved);
  });

  it("rolls the whole page back on an equal revision with different accepted identity", async () => {
    await run(mockDownload([remote(20, 4)]));
    const before = await snapshot();
    await expect(run(mockDownload([remote(10), remote(20, 4, {accepted_revision_id: remoteId(888)})])))
      .rejects.toThrow("Inconsistent remote workout template revision identity");
    expect(await snapshot()).toEqual(before);
    expect(await getAcceptedTemplateBaseline(db, owner, remoteId(10))).toBeNull();
  });

  it("rolls the whole page back when a later template ID belongs to another owner", async () => {
    const other = remoteId(999);
    await db.runAsync("INSERT INTO profiles (id) VALUES (?)", [other]);
    const foreign = await service.create(other, {id: remoteId(20), ...input()});
    await expect(run(mockDownload([remote(10), remote(20)]))).rejects.toThrow("another owner");
    expect(await service.get(other, foreign.id)).toEqual(foreign);
    expect(await service.list(owner)).toEqual([]);
  });

  it("ignores a fetched page after an account switch and unsubscribes", async () => {
    const other = remoteId(999);
    const mocked = mockDownload(async () => {
      mocked.emit("SIGNED_IN", {user: {id: other}, access_token: uploadTestToken(other, randomUUID())});
      return [remote(10)];
    });
    await expect(run(mocked)).rejects.toThrow("session changed");
    expect(await snapshot()).toEqual([[], []]);
    expect(mocked.unsubscribe).toHaveBeenCalledTimes(1);
  });

  it("rolls back template and baseline writes if the caller generation changes during the page transaction", async () => {
    let active = true;
    const execute = db.runAsync;
    jest.spyOn(db, "runAsync").mockImplementation(async (...args: unknown[]) => {
      const result = await execute(...args);
      if (String(args[0]).startsWith("INSERT INTO workout_template_baselines")) active = false;
      return result;
    });
    await expect(run(mockDownload([remote(10)]), () => active)).rejects.toThrow("session changed");
    expect(await snapshot()).toEqual([[], []]);
    expect(await getAcceptedTemplateBaseline(db, owner, remoteId(10))).toBeNull();
  });
});
